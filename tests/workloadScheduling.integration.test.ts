import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { resolveAppliedPlanAt } from "../lib/workload/revisionResolver";
import { proposeChainChanges } from "../lib/workload/scheduling";
import { addDays } from "../lib/workload/timelineDates";
import { withWorkloadSupportFixture } from "./helpers/workloadSupportFixture";
import { assertWorkloadDatabaseIdentity } from "./helpers/workloadTestDb";

test("moving a chain preserves the linked fixed milestone and masks a restricted cross-project edge", async () => {
  await withWorkloadSupportFixture(async (f) => {
    const on = f.effectiveOn;
    const [root, next] = f.tasks;
    const follow = addDays(on, 1);
    const later = addDays(on, 2);
    const rollback = new Error("Rollback chain fixture");
    await assert.rejects(f.db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      const p = await tx.project.create({ data: { name: "Restricted fixture", ownerId: f.admin } });
      const key = randomUUID();
      const added = await tx.workloadProgram.create({ data: { canonicalKey: key } });
      await tx.sourceBinding.create({ data: { programId: added.id, kind: "PROJECT", sourceId: p.id,
        phase: "DELIVERY", layer: "CONFIRMED", effectiveFrom: new Date("2026-01-01") } });
      await tx.projectMember.create({ data: { projectId: p.id, userId: f.lead } });
      const updated = await tx.task.update({ where: { id: next.id }, data: { projectId: p.id, dueDate: new Date(follow + "T08:00:00+07:00") } });
      const baselineA = await resolveAppliedPlanAt(tx, root.id, on);
      const baselineB = await resolveAppliedPlanAt(tx, next.id, on);
      assert.ok(baselineA && baselineB);
      await tx.taskPlanRevision.update({ where: { id: baselineA.id }, data: {
        plannedStartOn: new Date(on), plannedEndOn: new Date(on),
      } });
      await tx.taskPlanRevision.update({ where: { id: baselineB.id }, data: {
        plannedStartOn: new Date(follow), plannedEndOn: new Date(follow),
        baseRelevantSnapshot: { projectId: p.id, assigneeId: f.lead },
      } });
      const calendar = await tx.workCalendarVersion.create({ data: {
        projectId: p.id, effectiveFrom: new Date(on), version: 1, weekdays: [1, 2, 3, 4, 5, 6, 7], exceptions: [],
      } });
      const edge = await tx.taskDependency.create({ data: { predecessorId: root.id, successorId: next.id,
        type: "FS", lagWorkingDays: 0, calendarVersionId: calendar.id } });
      const fixed = await tx.projectMilestone.create({ data: { title: "Fixed fixture", projectId: p.id, onDate: new Date(follow), isFixed: true } });
      await tx.projectMilestone.create({ data: { title: "Unrelated fixture", projectId: p.id, onDate: new Date(on), isFixed: true } });
      const constraint = await tx.milestoneTaskConstraint.create({ data: { taskId: next.id, milestoneId: fixed.id,
        boundary: "FINISH", relation: "ON_OR_BEFORE", calendarVersionId: calendar.id } });
      const input = { rootTaskId: root.id, plannedStartOn: later, plannedEndOn: later, effectiveOn: on,
        alternative: { kind: "RESOURCE" as const, assumption: "Support availability requires confirmation" } };
      const allowed = await proposeChainChanges(tx, { id: f.lead }, input);
      assert.ok(allowed.ok);
      assert.deepEqual(allowed.value.changes.map(({ taskId, after }) => [taskId, after.plannedStartOn, after.plannedEndOn]),
        [[root.id, later, later], [next.id, addDays(later, 1), addDays(later, 1)]]);
      assert.deepEqual(allowed.value.conflicts, [{ taskId: next.id, code: "FIXED_MILESTONE" }]);
      assert.deepEqual(allowed.value.warnings, [{ taskId: next.id, code: "COMMITMENT" }]);
      assert.equal(allowed.value.preview?.label, "PROPOSED");
      assert.equal(allowed.value.alternative?.assumption, input.alternative.assumption);
      assert.deepEqual(await tx.task.findUniqueOrThrow({ where: { id: next.id } }), updated);
      assert.deepEqual(await tx.projectMilestone.findUniqueOrThrow({ where: { id: fixed.id } }), fixed);
      assert.deepEqual(await tx.milestoneTaskConstraint.findUniqueOrThrow({ where: { id: constraint.id } }), constraint);
      assert.deepEqual(await tx.taskDependency.findUniqueOrThrow({ where: { id: edge.id } }), edge);
      await tx.projectMember.delete({ where: { projectId_userId: { projectId: p.id, userId: f.lead } } });
      const hidden = await proposeChainChanges(tx, { id: f.lead }, input);
      assert.equal(hidden.ok ? null : hidden.code, "RESTRICTED_EDGE");
      assert.ok(!JSON.stringify(hidden).includes(next.id) && !JSON.stringify(hidden).includes(p.id));
      throw rollback;
    }, { timeout: 25_000 }), (error) => error === rollback);
  });
});
