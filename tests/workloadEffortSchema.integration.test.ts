import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Prisma } from "@prisma/client";
import { assertTaskAccess } from "../lib/taskAccess";
import type { WorkloadEffortTemplateKey } from "../lib/workload/types";
import { assertWorkloadDatabaseIdentity, createWorkloadTestDb, workloadFixtureFingerprint } from "./helpers/workloadTestDb";

const migration = "20261118112000_workload_20";
const tables = ["TaskParticipation", "EffortTemplateVersion", "TaskWorkIntensityInterval"];
const date = (day: string) => new Date(day + "T00:00:00Z");

test("wl-14 installed effort tables with nullable work type, date intervals and restrictive foreign keys", async () => {
  const db = await createWorkloadTestDb();
  try {
    assert.deepEqual(await db.$queryRaw<{ migration_name: string }[]>`
      SELECT migration_name FROM "_prisma_migrations"
      WHERE migration_name = ${migration} AND finished_at IS NOT NULL AND rolled_back_at IS NULL
    `, [{ migration_name: migration }]);
    const columns = await db.$queryRaw<{ table_name: string; column_name: string; data_type: string; is_nullable: string }[]>`
      SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns
      WHERE table_schema = 'public' AND (table_name IN (${Prisma.join(tables)})
        OR (table_name = 'Task' AND column_name = 'workTypeCode'))
    `;
    assert.deepEqual([...new Set(columns.map((row) => row.table_name))].sort(), [...tables, "Task"].sort());
    assert.deepEqual(columns.filter(({ data_type }) => data_type === "date").map(({ column_name }) => column_name).sort(),
      ["endsOn", "endsOn", "startsOn", "startsOn"]);
    assert.equal(columns.find(({ column_name }) => column_name === "workTypeCode")?.is_nullable, "YES");
    assert.ok(columns.filter(({ column_name }) => ["hoursPerWorkingDay", "overrideRate"].includes(column_name))
      .every(({ data_type, is_nullable }) => data_type === "numeric" && is_nullable === "YES"));
    const constraints = await db.$queryRaw<{ name: string; kind: string; validated: boolean; delete_rule: string }[]>`
      SELECT c.conname AS name, c.contype::text AS kind, c.convalidated AS validated, c.confdeltype::text AS delete_rule
      FROM pg_constraint c JOIN pg_class rel ON rel.oid = c.conrelid JOIN pg_namespace ns ON ns.oid = rel.relnamespace
      WHERE ns.nspname = 'public' AND (rel.relname IN (${Prisma.join(tables)}) OR c.conname = 'Task_workTypeCode_check')
        AND c.contype IN ('c', 'f', 'x')
    `;
    assert.ok(constraints.every(({ validated }) => validated));
    assert.equal(constraints.filter(({ kind }) => kind === "c").length, 5);
    assert.equal(constraints.filter(({ kind, delete_rule }) => kind === "f" && delete_rule === "r").length, 4);
    assert.equal(constraints.find(({ name }) => name === "TaskParticipation_liveTaskId_fkey")?.delete_rule, "n");
    assert.deepEqual(constraints.filter(({ kind }) => kind === "x").map(({ name }) => name).sort(),
      ["EffortTemplateVersion_no_overlap", "TaskWorkIntensityInterval_no_overlap"]);
  } finally {
    await db.$disconnect();
  }
});

async function rejectWrite(tx: Prisma.TransactionClient, write: () => Promise<unknown>, reason: RegExp) {
  await tx.$executeRawUnsafe("SAVEPOINT workload_unit14");
  try {
    await assert.rejects(write, reason);
  } finally {
    await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT workload_unit14");
    await tx.$executeRawUnsafe("RELEASE SAVEPOINT workload_unit14");
  }
}

test("effort intervals distinguish zero from missing and protect dated template provenance", async () => {
  const db = await createWorkloadTestDb();
  const [ownerId, outsiderId, projectId, taskId, programId, participationId, workTypeCode] =
    Array.from({ length: 7 }, () => randomUUID());
  const start = date("2026-11-01");
  const end = date("2026-11-15");
  const next = date("2026-11-16");
  const rollback = new Error("Roll back all wl-14 fixtures");
  const fingerprint = async () => workloadFixtureFingerprint(await Promise.all([
    db.task.findMany({ select: { id: true, workTypeCode: true, assigneeId: true }, orderBy: { id: "asc" } }),
    db.taskParticipation.count(), db.effortTemplateVersion.count(), db.taskWorkIntensityInterval.count(),
    db.workloadAudit.count(), db.projectMember.count(),
  ]));
  try {
    const before = await fingerprint();
    await assert.rejects(db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      await tx.user.createMany({ data: [ownerId, outsiderId].map((id) => ({
        id, email: id + "@test.invalid", name: "wl-14 fixture", passwordHash: "unused",
      })) });
      await tx.project.create({ data: { id: projectId, ownerId, name: "wl-14 project" } });
      const task = await tx.task.create({
        data: { id: taskId, projectId, creatorId: ownerId, assigneeId: ownerId, title: "Audio operator" },
      });
      assert.equal(task.workTypeCode, null);
      await rejectWrite(tx, () => tx.task.update({ where: { id: taskId }, data: { workTypeCode: " " } }), /Task_workTypeCode_check/);

      await tx.workloadProgram.create({ data: { id: programId, canonicalKey: "program:" + projectId } });
      await tx.workloadParticipation.create({ data: {
        id: participationId, programId, phase: "DELIVERY", assigneeKey: "PERSON:" + ownerId, userId: ownerId, requiredLevel: "AE",
      } });
      const key = {
        programTypeCode: "GLOBAL", tier: "ANY", workTypeCode, role: "LEAD", intensity: "MEDIUM",
      } satisfies WorkloadEffortTemplateKey;
      const template = { ...key, startsOn: start, endsOn: end };
      const missing = await tx.effortTemplateVersion.create({ data: { ...template, hoursPerWorkingDay: null } });
      const zero = await tx.effortTemplateVersion.create({ data: { ...template, startsOn: next, endsOn: null, hoursPerWorkingDay: 0 } });
      assert.equal(missing.hoursPerWorkingDay, null);
      assert.equal(zero.hoursPerWorkingDay?.toString(), "0");
      await rejectWrite(tx, () => tx.effortTemplateVersion.create({ data: { ...template, startsOn: end, endsOn: next } }),
        /EffortTemplateVersion_no_overlap/);
      await rejectWrite(tx, () => tx.effortTemplateVersion.create({ data: { ...template, intensity: "LIGHT", hoursPerWorkingDay: -1 } }),
        /EffortTemplateVersion_dates_rate_and_key_check/);
      await tx.effortTemplateVersion.create({ data: { ...template, programTypeCode: "EVENT", tier: "A", hoursPerWorkingDay: 2 } });

      const participant = { taskId, userId: ownerId, participationId, role: "LEAD", intensity: "MEDIUM" } as const;
      await rejectWrite(tx, () => tx.taskParticipation.create({ data: { ...participant, templateOverrideId: missing.id } }),
        /TaskParticipation_override_check/);
      await rejectWrite(tx, () => tx.taskParticipation.create({
        data: { ...participant, templateOverrideId: randomUUID(), overrideReason: "Actual project rate" },
      }), /Foreign key constraint violated/);
      const row = await tx.taskParticipation.create({
        data: { ...participant, templateOverrideId: zero.id, overrideReason: "Documented zero rate" },
      });
      await rejectWrite(tx, () => tx.taskParticipation.create({ data: participant }), /Unique constraint failed/);
      await rejectWrite(tx, () => tx.effortTemplateVersion.delete({ where: { id: zero.id } }), /TaskParticipation_templateOverrideId_fkey/);
      assert.equal(await tx.projectMember.count({ where: { projectId } }), 0);

      const interval = { taskParticipationId: row.id, startsOn: start, endsOn: end, intensity: "MEDIUM" } as const;
      assert.equal((await tx.taskWorkIntensityInterval.create({ data: interval })).overrideRate, null);
      await rejectWrite(tx, () => tx.taskWorkIntensityInterval.create({
        data: { ...interval, startsOn: next, endsOn: next, overrideRate: 0 },
      }), /TaskWorkIntensityInterval_dates_and_rate_check/);
      await rejectWrite(tx, () => tx.taskWorkIntensityInterval.create({
        data: { ...interval, startsOn: end, endsOn: next, intensity: "HEAVY" },
      }), /TaskWorkIntensityInterval_no_overlap/);
      const rate = await tx.taskWorkIntensityInterval.create({
        data: { ...interval, startsOn: next, endsOn: next, overrideRate: 0, reason: "Confirmed no charge" },
      });
      assert.equal(rate.overrideRate?.toString(), "0");

      const update = () => tx.taskParticipation.updateMany({
        where: { id: row.id, version: row.version }, data: { version: { increment: 1 } },
      });
      assert.equal((await update()).count, 1);
      assert.equal((await update()).count, 0);
      const audit = { actorId: ownerId, kind: "EFFORT_CHANGED", entityType: "TASK_PARTICIPATION", entityId: row.id, idempotencyKey: randomUUID() };
      await tx.workloadAudit.create({ data: audit });
      await rejectWrite(tx, async () => {
        await tx.task.update({ where: { id: taskId }, data: { workTypeCode } });
        await tx.workloadAudit.create({ data: audit });
      }, /Unique constraint failed/);
      await rejectWrite(tx, async () => {
        await tx.task.update({ where: { id: taskId }, data: { workTypeCode } });
        const access = await assertTaskAccess(tx, { id: outsiderId, role: "USER" }, taskId, "EDIT");
        if ("error" in access) throw new Error(access.error);
      }, /Bạn không có quyền/);
      assert.equal((await tx.task.findUniqueOrThrow({ where: { id: taskId } })).workTypeCode, null);
      await tx.task.delete({ where: { id: taskId } });
      const historical = await tx.taskParticipation.findUniqueOrThrow({ where: { id: row.id } });
      assert.equal(historical.liveTaskId, null);
      assert.equal(historical.taskId, taskId);
      assert.equal(historical.templateOverrideId, zero.id);
      assert.equal(await tx.taskWorkIntensityInterval.count({ where: { taskParticipationId: row.id } }), 2);
      throw rollback;
    }, { timeout: 25_000 }), (error) => error === rollback);
    assert.equal(await fingerprint(), before);
  } finally {
    await db.$disconnect();
  }
});
