import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import test from "node:test";
import { Prisma } from "@prisma/client";
import type { WorkloadPolicyPayload } from "../lib/workload/types";
import { assertWorkloadDatabaseIdentity, createWorkloadTestDb, workloadFixtureFingerprint } from "./helpers/workloadTestDb";

const migration = "20261118110000_workload_00";
const tables = [
  "WorkloadProgram", "SourceBinding", "WorkloadStaffLevelHistory", "WorkloadPolicyVersion",
  "WorkloadCapacityOverride", "WorkloadPeriodLock", "WorkloadTeamManager", "WorkloadProgramCoordinator", "WorkloadAudit",
];
const date = (day: string) => new Date(day + "T00:00:00Z");

test("the guarded PostgreSQL database has the Stage B foundation migration and validated storage constraints", async () => {
  const db = await createWorkloadTestDb();
  try {
    const applied = await db.$queryRaw<{ migration_name: string; finished_at: Date | null; rolled_back_at: Date | null }[]>`
      SELECT migration_name, finished_at, rolled_back_at FROM "_prisma_migrations" WHERE migration_name = ${migration}
    `;
    assert.equal(applied.length, 1);
    assert.ok(applied[0].finished_at && !applied[0].rolled_back_at);
    const catalog = await db.$queryRaw<{ table_name: string; column_name: string; data_type: string }[]>`
      SELECT table_name, column_name, data_type FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name IN (${Prisma.join(tables)})
    `;
    assert.deepEqual([...new Set(catalog.map(({ table_name }) => table_name))].sort(), [...tables].sort());
    assert.deepEqual(catalog.filter(({ data_type }) => data_type === "date").map(({ column_name }) => column_name).sort(),
      ["effectiveFrom", "effectiveFrom", "effectiveTo", "endsOn", "endsOn", "month", "startsOn", "startsOn"]);
    const constraints = await db.$queryRaw<{ name: string; kind: string; validated: boolean; delete_rule: string }[]>`
      SELECT c.conname AS name, c.contype::text AS kind, c.convalidated AS validated, c.confdeltype::text AS delete_rule
      FROM pg_constraint c JOIN pg_class rel ON rel.oid = c.conrelid JOIN pg_namespace ns ON ns.oid = rel.relnamespace
      WHERE ns.nspname = 'public' AND rel.relname IN (${Prisma.join(tables)}) AND c.contype IN ('c', 'f')
    `;
    assert.equal(constraints.filter(({ kind }) => kind === "c").length, 7);
    assert.equal(constraints.filter(({ kind, delete_rule }) => kind === "f" && delete_rule === "r").length, 10);
    assert.ok(constraints.every(({ validated }) => validated));
    const indexes = await db.$queryRaw<{ indexname: string; indexdef: string }[]>`
      SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'
      AND indexname IN ('SourceBinding_current_source_key', 'WorkloadStaffLevelHistory_active_user_key', 'WorkloadCapacityOverride_active_user_key')
    `;
    assert.equal(indexes.length, 3);
    assert.ok(indexes.every(({ indexdef }) => /CREATE UNIQUE INDEX.+WHERE .*IS NULL/.test(indexdef)));
  } finally {
    await db.$disconnect();
  }
});

async function rejectWrite(tx: Prisma.TransactionClient, write: () => Promise<unknown>, error: RegExp) {
  await tx.$executeRawUnsafe("SAVEPOINT workload_unit12");
  try {
    await assert.rejects(write, error);
  } finally {
    await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT workload_unit12");
    await tx.$executeRawUnsafe("RELEASE SAVEPOINT workload_unit12");
  }
}

test("current bindings, inclusive dates, policy immutability and CAS preserve unrelated records", async () => {
  const db = await createWorkloadTestDb();
  const programId = randomUUID();
  const userId = randomUUID();
  const teamId = randomUUID();
  const sourceId = randomUUID();
  const version = randomInt(1_000_000_000, 2_000_000_000);
  const start = date("2026-11-01");
  const later = date("2026-11-02");
  const rollback = new Error("Roll back all Unit12 fixtures");
  const fingerprint = async () => workloadFixtureFingerprint(await Promise.all([
    db.user.findMany({ select: { id: true, role: true, isActive: true, sessionVersion: true }, orderBy: { id: "asc" } }),
    db.project.findMany({ select: { id: true, ownerId: true, status: true, revenue: true }, orderBy: { id: "asc" } }),
    db.crmSetting.findMany({ orderBy: { key: "asc" } }),
    db.workloadProgram.count(),
    db.workloadPolicyVersion.count(),
    db.workloadAudit.count(),
  ]));
  try {
    const original = await fingerprint();
    await assert.rejects(db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      await tx.user.create({ data: { id: userId, email: userId + "@test.invalid", name: "WL12 fixture", role: "ACCOUNT", passwordHash: "unused" } });
      await tx.salesTeam.create({ data: { id: teamId, name: "WL12 team " + teamId } });
      await tx.project.create({ data: { id: sourceId, ownerId: userId, name: "WL12 project " + sourceId } });
      const program = await tx.workloadProgram.create({ data: { id: programId, teamId, canonicalKey: "program:" + sourceId } });
      await rejectWrite(tx, () => tx.workloadProgram.create({ data: { canonicalKey: program.canonicalKey } }), /Unique constraint failed/);
      const binding = { programId, sourceId, kind: "PROJECT", phase: "DELIVERY", layer: "CONFIRMED" } as const;
      await tx.sourceBinding.create({ data: { ...binding, effectiveFrom: start, effectiveTo: start } });
      const current = await tx.sourceBinding.create({ data: { ...binding, effectiveFrom: later } });
      assert.equal(current.effectiveTo, null);
      await rejectWrite(tx, () => tx.sourceBinding.create({ data: { ...binding, effectiveFrom: later } }), /Unique constraint failed/);
      await rejectWrite(tx, () => tx.sourceBinding.create({ data: { ...binding, effectiveFrom: later, effectiveTo: start } }), /SourceBinding_source_and_dates_check/);
      await rejectWrite(tx, () => tx.sourceBinding.create({ data: { ...binding, programId: randomUUID(), effectiveFrom: start, effectiveTo: start } }), /Foreign key constraint violated/);

      await tx.workloadStaffLevelHistory.create({ data: { userId, level: "AE", startsOn: start, endsOn: start } });
      await tx.workloadStaffLevelHistory.create({ data: { userId, level: "AD", startsOn: later } });
      assert.equal((await tx.user.findUniqueOrThrow({ where: { id: userId } })).role, "ACCOUNT");
      await rejectWrite(tx, () => tx.workloadStaffLevelHistory.create({ data: { userId, level: "AM", startsOn: date("2026-11-03") } }), /Unique constraint failed/);
      const missing = await tx.workloadCapacityOverride.create({ data: { userId, startsOn: start, endsOn: start, points: null, reason: "Chưa cấu hình" } });
      const zero = await tx.workloadCapacityOverride.create({ data: { userId, startsOn: later, points: 0, reason: "Đã xác nhận tạm nghỉ" } });
      assert.equal(missing.points, null);
      assert.equal(zero.points?.toString(), "0");
      await rejectWrite(tx, () => tx.workloadCapacityOverride.create({ data: { userId, startsOn: date("2026-11-03"), points: -1, reason: "Fixture invalid" } }), /WorkloadCapacityOverride_points_and_dates_check/);

      const payload: WorkloadPolicyPayload = {
        monthlyPoints: [], actualCapacity: [], calendarVersionIds: [], hoursToPoints: null,
        staffing: { allowedLevels: ["AD", "AM"] }, onboardingTemplates: [{ level: "AM", monthOffset: 0, capacity: null }],
      };
      const policy = await tx.workloadPolicyVersion.create({ data: { version, effectiveFrom: start, payload } });
      assert.deepEqual(policy.payload, payload);
      await rejectWrite(tx, () => tx.workloadPolicyVersion.update({ where: { id: policy.id }, data: { payload: {} } }), /Published Workload policy versions are immutable/);
      await rejectWrite(tx, () => tx.workloadPolicyVersion.delete({ where: { id: policy.id } }), /Published Workload policy versions are immutable/);

      const entry = { actorId: userId, kind: "PERIOD_LOCKED", entityType: "PERIOD", entityId: "2026-11", idempotencyKey: randomUUID() };
      const audit = await tx.workloadAudit.create({ data: entry });
      await rejectWrite(tx, () => tx.workloadPeriodLock.create({ data: { month: later, reason: "Fixture", openedAuditId: audit.id } }), /WorkloadPeriodLock_month_and_reason_check/);
      await tx.workloadPeriodLock.create({ data: { month: start, reason: "Fixture", openedAuditId: audit.id } });
      await rejectWrite(tx, () => tx.workloadAudit.delete({ where: { id: audit.id } }), /WorkloadPeriodLock_openedAuditId_fkey/);
      assert.equal(await tx.workloadTeamManager.count({ where: { teamId, userId } }), 0);
      assert.equal(await tx.workloadProgramCoordinator.count({ where: { programId, userId } }), 0);
      await tx.workloadTeamManager.create({ data: { teamId, userId } });
      await tx.workloadProgramCoordinator.create({ data: { programId, userId } });
      await rejectWrite(tx, () => tx.workloadProgramCoordinator.create({ data: { programId, userId: randomUUID() } }), /Foreign key constraint violated/);

      const cas = () => tx.workloadProgram.updateMany({
        where: { id: programId, version: program.version }, data: { version: { increment: 1 } },
      });
      assert.equal((await cas()).count, 1);
      assert.equal((await cas()).count, 0);
      await rejectWrite(tx, async () => {
        await tx.workloadProgram.update({ where: { id: programId }, data: { version: { increment: 1 } } });
        await tx.workloadAudit.create({ data: entry });
      }, /Unique constraint failed/);
      assert.equal((await tx.workloadProgram.findUniqueOrThrow({ where: { id: programId } })).version, program.version + 1);
      throw rollback;
    }, { timeout: 25_000 }), (error) => error === rollback);
    assert.equal(await fingerprint(), original);
    assert.equal(await db.sourceBinding.count({ where: { programId } }), 0);
  } finally {
    await db.$disconnect();
  }
});
