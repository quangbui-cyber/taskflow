import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { getProjectTimeline, previewOrSaveTaskPlan, saveGroupStageA } from "../lib/workload/timelineService";
import { assertWorkloadDatabaseIdentity, createWorkloadTestDb, withWorkloadUserFixture } from "./helpers/workloadTestDb";

test("the project timeline reads and updates the same native Task ID across reloads", async (t) => {
  const previous = process.env.WORKLOAD_ENABLED;
  const previousPlanning = process.env.WORKLOAD_PLANNING_ENABLED;
  process.env.WORKLOAD_ENABLED = "true";
  process.env.WORKLOAD_PLANNING_ENABLED = "false";
  t.after(() => {
    for (const [key, value] of [["WORKLOAD_ENABLED", previous], ["WORKLOAD_PLANNING_ENABLED", previousPlanning]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const db = await createWorkloadTestDb();
  const projectId = randomUUID();
  try {
    await withWorkloadUserFixture(db, async (admin) => {
      await withWorkloadUserFixture(db, async (outsider) => {
        const task = await db.$transaction(async (tx) => {
          await assertWorkloadDatabaseIdentity(tx);
          await tx.user.update({ where: { id: admin.id }, data: { role: "ADMIN" } });
          await tx.project.create({ data: { id: projectId, name: "Project UI fixture", ownerId: admin.id, category: "INTERNAL" } });
          return tx.task.create({ data: { projectId, creatorId: admin.id, title: "Native task", dueDate: new Date("2026-11-18T06:00:00Z") } });
        });
        try {
          const params = { projectId, from: "2026-11-01", to: "2026-11-30" };
          const group = await saveGroupStageA(db, admin, { projectId, parentId: null, kind: "PHASE", name: "Delivery" });
          assert.ok(group.ok);
          const input = { taskId: task.id, expectedPlanningVersion: 0, expectedTaskUpdatedAt: task.updatedAt.toISOString(),
            plannedStartOn: null, plannedEndOn: null, groupId: group.data.id };
          const first = await previewOrSaveTaskPlan(db, admin, input, true);
          assert.ok(first.ok && first.data.plan.taskId === task.id && first.data.plan.planningVersion === 1);
          assert.equal(first.data.plan.plannedStartOn, null);
          const next = { ...input, expectedPlanningVersion: 1, expectedTaskUpdatedAt: first.data.plan.taskUpdatedAt,
            plannedStartOn: "2026-11-18", plannedEndOn: "2026-11-20" };
          assert.equal((await previewOrSaveTaskPlan(db, outsider, next, true)).ok, false);
          assert.ok((await previewOrSaveTaskPlan(db, admin, next, true)).ok);
          const view = await getProjectTimeline(db, admin, params);
          assert.ok(view.ok);
          assert.equal(view.data.calendar, null);
          assert.equal(view.data.plans.length, 1);
          const stored = view.data.plans[0];
          assert.equal(stored.taskId, task.id);
          assert.equal(stored.plannedEndOn, "2026-11-20");
          assert.equal(stored.groupId, group.data.id);
          assert.equal(stored.dueDate, task.dueDate?.toISOString());
          assert.ok(view.data.conflicts.some((conflict) => conflict.kind === "DEADLINE" && conflict.taskId === task.id));
          const count = await db.task.count({ where: { projectId } });
          assert.equal(count, 1);
        } finally {
          await db.$transaction(async (tx) => {
            await assertWorkloadDatabaseIdentity(tx);
            await tx.timelineAudit.deleteMany({ where: { projectId } });
            await tx.project.delete({ where: { id: projectId } });
          });
        }
      });
    });
  } finally {
    await db.$disconnect();
  }
});
