import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Prisma } from "@prisma/client";
import { saveTaskPlanCoreTx, toTaskPlanDTO } from "../lib/workload/taskPlan";
import { assertWorkloadDatabaseIdentity, createWorkloadTestDb, workloadFixtureFingerprint } from "./helpers/workloadTestDb";

async function withRollback(run: (tx: Prisma.TransactionClient) => Promise<void>) {
  const db = await createWorkloadTestDb();
  const rollback = new Error("Rollback successful test fixture");
  try {
    const fingerprint = async () => workloadFixtureFingerprint(await db.task.findMany({
      orderBy: { id: "asc" },
      select: { id: true, startDate: true, dueDate: true, completedAt: true, planningVersion: true, updatedAt: true },
    }));
    const before = await fingerprint();
    await assert.rejects(db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      await run(tx);
      throw rollback;
    }), (err) => err === rollback);
    assert.equal(await fingerprint(), before);
  } finally {
    await db.$disconnect();
  }
}

async function createFixture(tx: Prisma.TransactionClient) {
  const userId = randomUUID();
  const projectId = randomUUID();
  await tx.user.create({ data: { id: userId, name: "Timeline fixture", email: userId + "@test.invalid", passwordHash: "unused" } });
  await tx.project.create({ data: { id: projectId, ownerId: userId, name: "Timeline fixture" } });
  return { creatorId: userId, projectId };
}

test("actual database contains new DATE columns, validated CHECKs, foreign keys and the applied migration", async () => {
  await withRollback(async (tx) => {
    const dateColumns = await tx.$queryRaw<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'Task' AND data_type = 'date'
        AND column_name IN ('plannedEndOn', 'plannedStartOn')
      ORDER BY column_name
    `;
    assert.deepEqual(dateColumns.map(({ column_name }) => column_name), ["plannedEndOn", "plannedStartOn"]);
    const constraints = await tx.$queryRaw<{ conname: string; convalidated: boolean }[]>`
      SELECT conname, convalidated FROM pg_constraint
      WHERE conname IN ('Task_planned_range_valid','TaskDependency_no_self','TemplateTask_offset_range_valid',
        'TemplateDependency_no_self','TemplateTask_templateId_groupKey_fkey','TimelineTemplate_ownerId_fkey')
    `;
    assert.equal(constraints.length, 6);
    assert.ok(constraints.every(({ convalidated }) => convalidated));
    const migration = await tx.$queryRaw<{ finished: boolean }[]>`
      SELECT finished_at IS NOT NULL AS finished FROM "_prisma_migrations"
      WHERE migration_name = '20261118100000_workload_timeline' AND rolled_back_at IS NULL
    `;
    assert.deepEqual(migration, [{ finished: true }]);
  });
});

test("unplanned default, distinct event milestone flag and template snapshot persist", async () => {
  await withRollback(async (tx) => {
    const fixture = await createFixture(tx);
    const legacy = await tx.task.create({ data: {
      ...fixture, title: "Legacy fixture", startDate: new Date("2026-11-19T03:00:00Z"),
      dueDate: new Date("2026-11-19T09:00:00Z"), status: "DONE", completedAt: new Date("2026-11-19T08:00:00Z"),
    } });
    const unplanned = toTaskPlanDTO(legacy, true);
    assert.equal(unplanned.planningVersion, 0);
    assert.equal(unplanned.plannedStartOn, null);
    const milestone = await tx.projectMilestone.create({
      data: { projectId: fixture.projectId, title: "Mốc thường", onDate: new Date("2026-11-18") },
    });
    assert.equal(milestone.isEventDay, false);
    const event = await tx.projectMilestone.update({ where: { id: milestone.id }, data: { isEventDay: true } });
    assert.equal(event.isEventDay, true);
    assert.equal(event.isFixed, false);
    const template = await tx.timelineTemplate.create({ data: {
      name: "Gala fixture", kind: "GALA", ownerId: fixture.creatorId,
      tasks: { create: { key: "prepare", title: "Chuẩn bị", startOffset: -5, endOffset: -1 } },
    }, include: { tasks: true } });
    assert.equal(template.shared, false);
    assert.equal(template.tasks[0].startOffset, -5);
    const patch = {
      taskId: legacy.id, expectedPlanningVersion: 0, expectedTaskUpdatedAt: unplanned.taskUpdatedAt,
      plannedStartOn: "2026-11-18", plannedEndOn: "2026-11-20",
    };
    const result = await saveTaskPlanCoreTx(tx, patch);
    assert.ok(result.ok);
    const stored = await tx.task.findUniqueOrThrow({ where: { id: legacy.id } });
    assert.equal(stored.planningVersion, 1);
    assert.equal(toTaskPlanDTO(stored, true).plannedEndOn, "2026-11-20");
    for (const field of ["id", "startDate", "dueDate", "completedAt", "status"] as const) assert.deepEqual(stored[field], legacy[field]);
    const stale = await saveTaskPlanCoreTx(tx, { ...patch, plannedEndOn: "2026-11-21" });
    assert.ok(!stale.ok && stale.code === "STALE");
    assert.deepEqual(await tx.task.findUniqueOrThrow({ where: { id: legacy.id } }), stored);
  });
});

test("composite template keys reject references to groups in another template", async () => {
  await withRollback(async (tx) => {
    const { creatorId } = await createFixture(tx);
    const first = await tx.timelineTemplate.create({ data: { ownerId: creatorId, name: "One", kind: "OTHER" } });
    const second = await tx.timelineTemplate.create({ data: { ownerId: creatorId, name: "Two", kind: "OTHER" } });
    await tx.templateGroup.create({ data: { templateId: first.id, key: "foreign", name: "Foreign" } });
    await assert.rejects(tx.templateTask.create({
      data: { templateId: second.id, key: "task", title: "Task", groupKey: "foreign", startOffset: 0, endOffset: 0 },
    }), (error) => typeof error === "object" && error !== null && "code" in error && error.code === "P2003");
  });
});
