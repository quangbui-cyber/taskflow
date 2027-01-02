import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { saveMilestoneConstraintTx } from "../lib/workload/milestoneConstraints";
import {
  deleteStructureStageA, getProjectTimeline, previewOrSaveTaskPlan, publishCalendarStageA, saveDependencyStageA,
  saveGroupStageA, saveMilestoneStageA,
} from "../lib/workload/timelineService";
import { assertWorkloadDatabaseIdentity, createWorkloadTestDb, withWorkloadUserFixture } from "./helpers/workloadTestDb";

test("Stage A resolves current native roles, preserves CAS, and blocks breaches of fixed milestones", async (t) => {
  const enabled = process.env.WORKLOAD_ENABLED, planning = process.env.WORKLOAD_PLANNING_ENABLED;
  process.env.WORKLOAD_ENABLED = "true";
  process.env.WORKLOAD_PLANNING_ENABLED = "false";
  t.after(() => {
    for (const [key, value] of [["WORKLOAD_ENABLED", enabled], ["WORKLOAD_PLANNING_ENABLED", planning]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const db = await createWorkloadTestDb();
  const projectId = randomUUID();
  try {
    await withWorkloadUserFixture(db, async (admin) => {
      await withWorkloadUserFixture(db, async (outsider) => {
        const { a, b } = await db.$transaction(async (tx) => {
          await assertWorkloadDatabaseIdentity(tx);
          await tx.user.update({ where: { id: admin.id }, data: { role: "ADMIN" } });
          await tx.project.create({ data: { id: projectId, ownerId: admin.id, name: "Timeline access fixtures", category: "INTERNAL" } });
          const a = await tx.task.create({ data: { projectId, creatorId: admin.id, title: "A",
            plannedStartOn: new Date("2026-11-16"), plannedEndOn: new Date("2026-11-17") } });
          const b = await tx.task.create({ data: { projectId, creatorId: admin.id, title: "B", dueDate: new Date("2026-11-19T12:00:00Z") } });
          return { a, b };
        });
        try {
          const query = { projectId, from: "2026-11-01", to: "2026-11-30" };
          const claimedAdmin = { id: outsider.id, role: "ADMIN", title: "AD" };
          assert.equal((await getProjectTimeline(db, claimedAdmin, query)).ok, false);
          const initial = await getProjectTimeline(db, admin, query);
          assert.ok(initial.ok && initial.data.calendar === null);
          const cal = { projectId, effectiveFrom: "2026-11-01", weekdays: [1, 2, 3, 4, 5], exceptions: [] };
          assert.equal((await publishCalendarStageA(db, claimedAdmin, cal)).ok, false);
          assert.equal((await publishCalendarStageA(db, admin, cal)).ok, true);
          const dependency = { predecessorId: a.id, successorId: b.id, type: "FS" as const, lagWorkingDays: 0 };
          assert.equal((await saveDependencyStageA(db, admin, dependency)).ok, true);
          const cycle = await saveDependencyStageA(db, admin, { ...dependency, predecessorId: b.id, successorId: a.id });
          assert.ok(!cycle.ok && cycle.code === "CYCLE");
          const group = await saveGroupStageA(db, admin, { projectId, parentId: null, kind: "PHASE", name: "Fixture group" });
          assert.ok(group.ok);
          const milestones = { projectId, title: "Mốc cố định", onDate: "2026-11-20", isFixed: true, isEventDay: true };
          const milestone = await saveMilestoneStageA(db, admin, milestones);
          assert.ok(milestone.ok);
          const marker = milestone.data;
          const fixedMove = await saveMilestoneStageA(db, admin, { ...milestones, id: marker.id, expectedVersion: marker.version, onDate: "2026-11-22" });
          assert.ok(!fixedMove.ok && fixedMove.code === "INVALID");
          const constraint = await db.$transaction((tx) => saveMilestoneConstraintTx(tx, admin, {
            milestoneId: marker.id, taskId: b.id, boundary: "FINISH", relation: "ON_OR_BEFORE",
          }));
          assert.ok(constraint.ok);
          const patch = { taskId: b.id, groupId: group.data.id, expectedPlanningVersion: 0,
            expectedTaskUpdatedAt: b.updatedAt.toISOString(), plannedStartOn: "2026-11-18", plannedEndOn: "2026-11-20" };
          assert.equal((await previewOrSaveTaskPlan(db, claimedAdmin, patch, true)).ok, false);
          const preview = await previewOrSaveTaskPlan(db, admin, { ...patch, plannedEndOn: "2026-11-21" }, false);
          assert.ok(preview.ok && preview.data.conflicts.some((item) => item.kind === "FIXED_MILESTONE"));
          const rejected = await previewOrSaveTaskPlan(db, admin, { ...patch, plannedEndOn: "2026-11-21" }, true);
          assert.equal(rejected.ok, false);
          const saved = await Promise.all([previewOrSaveTaskPlan(db, admin, patch, true), previewOrSaveTaskPlan(db, admin, patch, true)]);
          assert.equal(saved.filter((x) => x.ok).length, 1);
          assert.equal(saved.filter((x) => !x.ok && x.code === "STALE").length, 1);
          const stored = await db.task.findUniqueOrThrow({ where: { id: b.id } });
          assert.equal(stored.planningVersion, 1);
          assert.deepEqual(stored.dueDate, b.dueDate);
          assert.equal(await db.timelineAudit.count({ where: { projectId, kind: "PLAN_SAVED" } }), 1);
          process.env.WORKLOAD_PLANNING_ENABLED = "true";
          const gated = await getProjectTimeline(db, admin, query);
          assert.ok(gated.ok && gated.data.canEditGroups && !gated.data.canEditStructure);
          const phase = { projectId, parentId: null, kind: "PHASE" as const, name: "Added while plans need approval" };
          const added = await saveGroupStageA(db, admin, phase);
          assert.ok(added.ok);
          const renamed = await saveGroupStageA(db, admin, { ...phase, id: added.data.id, expectedVersion: added.data.version, name: "Renamed" });
          assert.ok(renamed.ok && renamed.data.name === "Renamed");
          assert.equal((await saveGroupStageA(db, claimedAdmin, phase)).ok, false);
          assert.equal((await deleteStructureStageA(db, admin, "GROUP", { id: added.data.id, expectedVersion: renamed.data.version })).ok, false);
          assert.equal((await saveMilestoneStageA(db, admin, milestones)).ok, false);
          assert.equal((await getProjectTimeline(db, admin, query)).ok, true);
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
