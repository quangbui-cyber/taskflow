import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { workloadPlanningEnabled } from "../lib/features";
import { querySchedule } from "../lib/workload/queries";
import { getProjectTimeline, previewOrSaveTaskPlan } from "../lib/workload/timelineService";
import { assertWorkloadDatabaseIdentity, createWorkloadTestDb, withWorkloadUserFixture, workloadFixtureFingerprint } from "./helpers/workloadTestDb";

test("Stage A can plan an authorized native task without planning, a calendar or capacity settings", async (t) => {
  for (const [key, value] of Object.entries({ WORKLOAD_ENABLED: "true", WORKLOAD_PLANNING_ENABLED: "false" })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  assert.equal(workloadPlanningEnabled(), false);
  const db = await createWorkloadTestDb();
  const projectId = randomUUID();
  const name = "Stage A release " + projectId;
  const range = { from: "2026-11-18", to: "2026-11-20" };
  const settings = async () => workloadFixtureFingerprint(await db.crmSetting.findMany({ orderBy: { key: "asc" } }));
  try {
    const initialSettings = await settings();
    await withWorkloadUserFixture(db, async (user) => {
      const task = await db.$transaction(async (tx) => {
        await assertWorkloadDatabaseIdentity(tx);
        await tx.project.create({ data: { id: projectId, name, ownerId: user.id, status: "ON_PROCESS", members: { create: { userId: user.id } } } });
        return tx.task.create({ data: { projectId, title: "Stage A native task", creatorId: user.id, assigneeId: user.id, dueDate: new Date("2026-11-19T10:00:00Z") } });
      });
      try {
        const before = await getProjectTimeline(db, user, { projectId, ...range });
        assert.ok(before.ok && before.data.calendar === null && before.data.plans[0].plannedStartOn === null);
        const saved = await previewOrSaveTaskPlan(db, user, {
          taskId: task.id, expectedPlanningVersion: 0, expectedTaskUpdatedAt: task.updatedAt.toISOString(),
          plannedStartOn: range.from, plannedEndOn: range.to, groupId: null,
        }, true);
        assert.ok(saved.ok && saved.data.plan.taskId === task.id);
        const overview = await querySchedule(db, user, { ...range, asOf: "2026-11-19", search: name });
        assert.ok(overview.ok);
        assert.equal(overview.data.rows[0].sourceHref, "/projects/" + projectId + "?view=gantt");
        const person = overview.data.people.find(({ userId }) => userId === user.id);
        assert.deepEqual(person?.counts.map(({ count }) => count), [1, 1, 1]);
        const persisted = await db.task.findUniqueOrThrow({ where: { id: task.id } });
        assert.deepEqual(persisted.dueDate, task.dueDate);
        assert.equal(await db.task.count({ where: { projectId } }), 1);

        process.env.WORKLOAD_ENABLED = "false";
        assert.equal((await getProjectTimeline(db, user, { projectId, ...range })).ok, false);
        assert.equal((await querySchedule(db, user, { ...range, asOf: "2026-11-19" })).ok, false);
        assert.deepEqual(await db.task.findUniqueOrThrow({ where: { id: task.id } }), persisted);
      } finally {
        await db.$transaction(async (tx) => {
          await assertWorkloadDatabaseIdentity(tx);
          await tx.timelineAudit.deleteMany({ where: { projectId } });
          await tx.project.delete({ where: { id: projectId } });
        });
      }
    });
    assert.equal(await settings(), initialSettings);
  } finally {
    await db.$disconnect();
  }
});
