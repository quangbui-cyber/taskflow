import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Prisma } from "@prisma/client";
import { assertTaskAccess } from "../lib/taskAccess";
import type { WorkloadAssigneeKey } from "../lib/workload/types";
import { assertWorkloadDatabaseIdentity, createWorkloadTestDb, workloadFixtureFingerprint } from "./helpers/workloadTestDb";

const migration = "20261118111000_workload_10";
const tables = [
  "WorkloadParticipation", "ParticipationSegment", "AccountingSourceInterval",
  "WorkloadScope", "ScopeResponsibility", "ScopeTask",
];
const date = (day: string) => new Date(day + "T00:00:00Z");

test("wl-13 is applied with validated inclusive date, identity and history constraints", async () => {
  const db = await createWorkloadTestDb();
  try {
    const migrations = await db.$queryRaw<{ migration_name: string }[]>
      (Prisma.sql`SELECT migration_name FROM "_prisma_migrations"
      WHERE migration_name = ${migration} AND finished_at IS NOT NULL AND rolled_back_at IS NULL`);
    assert.deepEqual(migrations, [{ migration_name: migration }]);

    const catalog = await db.$queryRaw<{ table_name: string; column_name: string; data_type: string }[]>
      (Prisma.sql`SELECT table_name, column_name, data_type FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name IN (${Prisma.join(tables)})`);
    assert.deepEqual([...new Set(catalog.map(({ table_name }) => table_name))].sort(), [...tables].sort());
    assert.deepEqual(catalog.filter(({ data_type }) => data_type === "date").map(({ column_name }) => column_name).sort(),
      ["endsOn", "endsOn", "endsOn", "startsOn", "startsOn", "startsOn"]);
    assert.equal(catalog.some(({ table_name, column_name }) => table_name === "WorkloadScope" && /points/i.test(column_name)), false);

    const constraints = await db.$queryRaw<{ name: string; kind: string; validated: boolean; delete_rule: string; definition: string }[]>
      (Prisma.sql`SELECT c.conname AS name, c.contype::text AS kind, c.convalidated AS validated,
        c.confdeltype::text AS delete_rule, pg_get_constraintdef(c.oid) AS definition
      FROM pg_constraint c JOIN pg_class rel ON rel.oid = c.conrelid JOIN pg_namespace ns ON ns.oid = rel.relnamespace
      WHERE ns.nspname = 'public' AND rel.relname IN (${Prisma.join(tables)}) AND c.contype IN ('c', 'f', 'x')`);
    assert.ok(constraints.every(({ validated }) => validated));
    assert.equal(constraints.filter(({ kind }) => kind === "c").length, 5);
    assert.equal(constraints.filter(({ kind, delete_rule }) => kind === "f" && delete_rule === "r").length, 8);
    assert.equal(constraints.find(({ name }) => name === "ScopeTask_taskId_fkey")?.delete_rule, "n");
    const exclusions = constraints.filter(({ kind }) => kind === "x");
    assert.deepEqual(exclusions.map(({ name }) => name).sort(), [
      "AccountingSourceInterval_no_overlap", "ParticipationSegment_no_overlap",
    ]);
    assert.ok(exclusions.every(({ definition }) => definition.includes("daterange") && definition.includes("'[]'")));
  } finally {
    await db.$disconnect();
  }
});

async function rejectWrite(tx: Prisma.TransactionClient, write: () => Promise<unknown>, reason: RegExp) {
  await tx.$executeRawUnsafe("SAVEPOINT workload_unit13");
  try {
    await assert.rejects(write, reason);
  } finally {
    await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT workload_unit13");
    await tx.$executeRawUnsafe("RELEASE SAVEPOINT workload_unit13");
  }
}

test("participants, source intervals, scopes and task snapshots preserve workload history", async () => {
  const db = await createWorkloadTestDb();
  const [programId, userId, coLeadId, slotId, projectId, taskId] = Array.from({ length: 6 }, () => randomUUID());
  const first = date("2026-11-01");
  const switchDay = date("2026-11-15");
  const nextDay = date("2026-11-16");
  const last = date("2026-11-30");
  const rollback = new Error("Roll back all wl-13 fixtures");
  const fingerprint = async () => workloadFixtureFingerprint(await Promise.all([
    db.user.findMany({ select: { id: true, role: true, isActive: true, sessionVersion: true }, orderBy: { id: "asc" } }),
    db.project.findMany({ select: { id: true, ownerId: true, status: true, revenue: true }, orderBy: { id: "asc" } }),
    db.task.findMany({ select: { id: true, creatorId: true, assigneeId: true, updatedAt: true }, orderBy: { id: "asc" } }),
    db.workloadAudit.count(), db.workloadParticipation.count(), db.workloadScope.count(), db.scopeTask.count(),
  ]));
  try {
    const before = await fingerprint();
    await assert.rejects(db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      await tx.user.createMany({ data: [userId, coLeadId].map((id) => ({
        id, email: id + "@test.invalid", name: "wl-13 fixture", passwordHash: "unused",
      })) });
      await tx.workloadProgram.create({ data: { id: programId, canonicalKey: "program:" + projectId } });
      await tx.project.create({ data: { id: projectId, ownerId: userId, name: "wl-13 project" } });
      const task = await tx.task.create({ data: { id: taskId, projectId, creatorId: userId, assigneeId: userId, title: "wl-13 task" } });

      const person = {
        programId, phase: "DELIVERY", userId, assigneeKey: ("PERSON:" + userId) as WorkloadAssigneeKey, requiredLevel: "AM",
      } as const;
      const participation = await tx.workloadParticipation.create({ data: { ...person, id: randomUUID() } });
      const coLead = await tx.workloadParticipation.create({
        data: { ...person, id: randomUUID(), userId: coLeadId, assigneeKey: "PERSON:" + coLeadId },
      });
      const slot = await tx.workloadParticipation.create({
        data: { ...person, id: randomUUID(), userId: null, slotId, assigneeKey: "SLOT:" + slotId, requiredLevel: "AE" },
      });
      assert.equal(slot.requiredLevel, "AE");
      await rejectWrite(tx, () => tx.workloadParticipation.create({ data: person }), /Unique constraint failed/);
      await rejectWrite(tx, () => tx.workloadParticipation.create({ data: { ...person, slotId } }), /WorkloadParticipation_assignee_check/);
      await rejectWrite(tx, () => tx.workloadParticipation.create({ data: { ...person, userId: null } }), /WorkloadParticipation_assignee_check/);
      await rejectWrite(tx, () => tx.workloadParticipation.create({ data: { ...person, assigneeKey: "SLOT:" + slotId } }), /WorkloadParticipation_assignee_check/);
      await rejectWrite(tx, () => tx.workloadParticipation.create({ data: { ...person, programId: randomUUID() } }), /Foreign key constraint violated/);

      const segment = { participationId: participation.id, startsOn: first, endsOn: switchDay, sizingRole: "LEAD", intensity: "MEDIUM" } as const;
      await tx.participationSegment.create({ data: segment });
      await tx.participationSegment.create({ data: { ...segment, participationId: coLead.id } });
      await rejectWrite(tx, () => tx.participationSegment.create({
        data: { ...segment, startsOn: switchDay, endsOn: last, sizingRole: "SUPPORT" },
      }), /ParticipationSegment_no_overlap/);
      const next = await tx.participationSegment.create({
        data: { ...segment, startsOn: nextDay, endsOn: last, adjustmentFactor: 1.5, adjustmentReason: "Peak delivery" },
      });
      assert.equal(next.adjustmentFactor.toString(), "1.5");
      await rejectWrite(tx, () => tx.participationSegment.create({
        data: { ...segment, participationId: slot.id, adjustmentFactor: 1.5 },
      }), /ParticipationSegment_dates_and_factor_check/);

      const interval = { participationId: participation.id, source: "TOTAL", startsOn: first, endsOn: switchDay } as const;
      await tx.accountingSourceInterval.create({ data: interval });
      await tx.accountingSourceInterval.create({ data: { ...interval, participationId: coLead.id } });
      await rejectWrite(tx, () => tx.accountingSourceInterval.create({
        data: { ...interval, source: "TASK", startsOn: switchDay, endsOn: last },
      }), /AccountingSourceInterval_no_overlap/);
      await tx.accountingSourceInterval.create({ data: { ...interval, source: "TASK", startsOn: nextDay, endsOn: last } });
      await rejectWrite(tx, () => tx.accountingSourceInterval.create({
        data: { ...interval, startsOn: nextDay, endsOn: first },
      }), /AccountingSourceInterval_dates_check|range lower bound/);

      const scope = await tx.workloadScope.create({ data: { id: randomUUID(), programId, title: "Production" } });
      assert.equal(await tx.scopeTask.count({ where: { scopeId: scope.id } }), 0);
      const responsibility = { scopeId: scope.id, participationId: participation.id, kind: "COORDINATE", startsOn: first, endsOn: last } as const;
      await tx.scopeResponsibility.create({ data: responsibility });
      await tx.scopeResponsibility.create({ data: { ...responsibility, kind: "REVIEW", startsOn: last } });
      await rejectWrite(tx, () => tx.scopeResponsibility.create({
        data: { ...responsibility, participationId: randomUUID() },
      }), /Foreign key constraint violated/);
      const snapshot = { kind: "PROJECT", projectId, taskId, assigneeId: task.assigneeId };
      const link = { scopeId: scope.id, taskId, sourceSnapshot: snapshot };
      const linked = await tx.scopeTask.create({ data: link });
      await rejectWrite(tx, () => tx.scopeTask.create({ data: link }), /Unique constraint failed/);
      await rejectWrite(tx, () => tx.scopeTask.create({ data: { ...link, taskId: randomUUID() } }), /Foreign key constraint violated/);

      const cas = () => tx.workloadScope.updateMany({
        where: { id: scope.id, version: scope.version }, data: { version: { increment: 1 } },
      });
      assert.equal((await cas()).count, 1);
      assert.equal((await cas()).count, 0);
      const audit = { actorId: userId, kind: "SCOPE_CHANGED", entityType: "SCOPE", entityId: scope.id, idempotencyKey: randomUUID() };
      await tx.workloadAudit.create({ data: audit });
      await rejectWrite(tx, async () => {
        await tx.workloadScope.update({ where: { id: scope.id }, data: { version: { increment: 1 } } });
        await tx.workloadAudit.create({ data: audit });
      }, /Unique constraint failed/);
      await rejectWrite(tx, async () => {
        await tx.workloadScope.update({ where: { id: scope.id }, data: { version: { increment: 1 } } });
        const access = await assertTaskAccess(tx, { id: coLeadId, role: "USER" }, taskId, "EDIT");
        if ("error" in access) throw new Error(access.error);
      }, /Bạn không có quyền/);
      assert.equal((await tx.workloadScope.findUniqueOrThrow({ where: { id: scope.id } })).version, scope.version + 1);
      assert.equal((await tx.task.findUniqueOrThrow({ where: { id: taskId } })).assigneeId, userId);

      await tx.task.delete({ where: { id: taskId } });
      const historical = await tx.scopeTask.findUniqueOrThrow({ where: { id: linked.id } });
      assert.equal(historical.taskId, null);
      assert.deepEqual(historical.sourceSnapshot, snapshot);
      throw rollback;
    }, { timeout: 25_000 }), (error) => error === rollback);
    assert.equal(await fingerprint(), before);
  } finally {
    await db.$disconnect();
  }
});
