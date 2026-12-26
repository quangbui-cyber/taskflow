import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { saveTaskPlanCoreTx, toTaskPlanDTO } from "../lib/workload/taskPlan";
import { assertWorkloadDatabaseIdentity, createWorkloadTestDb, withWorkloadUserFixture, workloadFixtureFingerprint } from "./helpers/workloadTestDb";

test("two initial saves race safely and a later native edit invalidates the timestamp", async () => {
  const db = await createWorkloadTestDb();
  const projectId = randomUUID();
  const otherProjectId = randomUUID();
  const taskId = randomUUID();
  const quickId = randomUUID();
  const nonfixture = async () => workloadFixtureFingerprint(await db.task.findMany({
    where: { id: { notIn: [taskId, quickId] } }, orderBy: { id: "asc" },
  }));
  try {
    const fingerprint = await nonfixture();
    await withWorkloadUserFixture(db, async ({ id: ownerId }) => {
      try {
        const { task, group, foreign, quick } = await db.$transaction(async (tx) => {
          await assertWorkloadDatabaseIdentity(tx);
          await tx.project.createMany({ data: [
            { id: projectId, name: "CAS fixture project", ownerId, category: "INTERNAL" },
            { id: otherProjectId, name: "CAS unrelated project", ownerId, category: "INTERNAL" },
          ] });
          const group = await tx.taskTimelineGroup.create({ data: { projectId, name: "Main", kind: "PHASE" } });
          const foreign = await tx.taskTimelineGroup.create({ data: { projectId: otherProjectId, name: "Foreign", kind: "PHASE" } });
          const task = await tx.task.create({ data: {
            id: taskId, projectId, creatorId: ownerId, title: "CAS legacy",
            startDate: new Date("2026-11-19T03:00:00.000Z"), dueDate: new Date("2026-11-19T09:00:00.000Z"),
          } });
          const quick = await tx.task.create({ data: { id: quickId, projectId, creatorId: ownerId, title: "CAS quick" } });
          const active = await tx.task.update({ where: { id: quick.id }, data: { status: "IN_PROGRESS" } });
          assert.equal(active.plannedStartOn, null);
          assert.equal(active.planningVersion, 0);
          return { task, group, foreign, quick: active };
        });

        const save = (patch: Parameters<typeof saveTaskPlanCoreTx>[1]) => db.$transaction(async (tx) => {
          await assertWorkloadDatabaseIdentity(tx);
          return saveTaskPlanCoreTx(tx, patch);
        });

        const patch = {
          taskId, expectedPlanningVersion: 0, expectedTaskUpdatedAt: task.updatedAt.toISOString(),
          plannedStartOn: "2026-11-18", plannedEndOn: "2026-11-20", groupId: group.id,
        };
        const both = await Promise.all([save(patch), save({ ...patch, plannedEndOn: "2026-11-22" })]);
        assert.equal(both.filter(x => x.ok).length, 1);
        assert.equal(both.filter(x => !x.ok && x.code === "STALE").length, 1);
        const saved = await db.task.findUniqueOrThrow({ where: { id: taskId } });
        assert.equal(saved.planningVersion, 1);
        assert.deepEqual(saved.startDate, task.startDate);
        assert.deepEqual(saved.dueDate, task.dueDate);
        assert.deepEqual(saved.completedAt, task.completedAt);

        const changed = await db.$transaction(async (tx) => {
          await assertWorkloadDatabaseIdentity(tx);
          return tx.task.update({ where: { id: taskId }, data: { title: "Native edit", updatedAt: new Date(saved.updatedAt.getTime() + 1000) } });
        });
        const staleTimestamp = await save({ ...patch, expectedPlanningVersion: 1, expectedTaskUpdatedAt: saved.updatedAt.toISOString() });
        assert.ok(!staleTimestamp.ok && staleTimestamp.code === "STALE");
        assert.deepEqual(await db.task.findUniqueOrThrow({ where: { id: taskId } }), changed);

        const firstQuick = {
          ...patch, taskId: quick.id, expectedTaskUpdatedAt: quick.updatedAt.toISOString(),
          plannedStartOn: null, plannedEndOn: null,
        };
        const refused = await save({ ...firstQuick, groupId: foreign.id });
        assert.ok(!refused.ok && refused.code === "INVALID");
        assert.deepEqual(await db.task.findUniqueOrThrow({ where: { id: quickId } }), quick);
        const grouped = await save(firstQuick);
        assert.ok(grouped.ok);
        const dto = toTaskPlanDTO(grouped.data, true);
        assert.equal(dto.planningVersion, 1);
        assert.equal(dto.plannedStartOn, null);
        assert.equal(dto.groupId, group.id);
        const withoutGroupChange = {
          taskId: quick.id, expectedPlanningVersion: dto.planningVersion, expectedTaskUpdatedAt: dto.taskUpdatedAt,
          plannedStartOn: null, plannedEndOn: null,
        };
        const unchangedGroup = await save(withoutGroupChange);
        assert.ok(unchangedGroup.ok);
        assert.equal(unchangedGroup.data.timelineGroupId, group.id);
        const cleared = await save({ ...withoutGroupChange,
          expectedPlanningVersion: unchangedGroup.data.planningVersion,
          expectedTaskUpdatedAt: unchangedGroup.data.updatedAt.toISOString(), groupId: null,
        });
        assert.ok(cleared.ok);
        assert.equal(cleared.data.timelineGroupId, null);
      } finally {
        await db.$transaction(async (tx) => {
          await assertWorkloadDatabaseIdentity(tx);
          await tx.project.deleteMany({ where: { id: { in: [projectId, otherProjectId] }, ownerId } });
        });
      }
    });
    assert.equal(await nonfixture(), fingerprint);
  } finally {
    await db.$disconnect();
  }
});
