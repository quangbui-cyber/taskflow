import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createTaskPlanProposal } from "../lib/workload/drafts";
import { readTaskPlanning } from "../lib/workload/planningView";
import { previewChanges } from "../lib/workload/preview";
import { resolveAppliedPlanAt } from "../lib/workload/revisionResolver";
import { addDays } from "../lib/workload/timelineDates";
import { withWorkloadSupportFixture } from "./helpers/workloadSupportFixture";
import { assertWorkloadDatabaseIdentity } from "./helpers/workloadTestDb";

test("shared Task planning data holds the official 4 hours while previewing 8, and masks inaccessible Task data", async () => {
  await withWorkloadSupportFixture(async (f) => {
    const on = f.effectiveOn;
    const asOf = new Date(on + "T08:00:00+07:00");
    const done = addDays(on, 1);
    const extension = addDays(on, 3);
    const [task] = f.tasks;
    const rollback = new Error("Rollback shared planning data test");
    await assert.rejects(f.db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      const snapshot = await resolveAppliedPlanAt(tx, task.id, on);
      assert.ok(snapshot);
      await tx.taskPlanRevision.update({ where: { id: snapshot.id }, data: {
        plannedStartOn: new Date(on), plannedEndOn: new Date(done), workTypeCode: f.programId,
      } });
      await tx.workCalendarVersion.create({ data: { projectId: f.projectId, effectiveFrom: new Date(on), version: 1,
        weekdays: [1, 2, 3, 4, 5, 6, 7], exceptions: [] } });
      await tx.workloadStaffLevelHistory.create({ data: { userId: f.lead, startsOn: new Date(on), level: "AM" } });
      await tx.effortTemplateVersion.create({ data: { startsOn: new Date(on), workTypeCode: f.programId, programTypeCode: "GLOBAL",
        tier: "ANY", role: "LEAD", intensity: "HEAVY", hoursPerWorkingDay: 2 } });
      await tx.scopeResponsibility.create({ data: { scopeId: f.scope.id, participationId: f.primary.id, kind: "EXECUTE",
        startsOn: new Date(on), endsOn: new Date(extension) } });
      const version = (await tx.workloadPolicyVersion.aggregate({ _max: { version: true } }))._max.version ?? 0;
      await tx.workloadPolicyVersion.create({ data: { effectiveFrom: new Date(on), version: version + 1,
        payload: { monthlyPoints: [], actualCapacity: [], calendarVersionIds: [], hoursToPoints: 0.5,
          staffing: { allowedLevels: [] }, onboardingTemplates: [] } } });
      const user = { id: f.lead };
      const current = await readTaskPlanning(tx, user, task.id, asOf);
      assert.ok(current.ok);
      assert.equal(current.value.taskId, task.id);
      assert.deepEqual(current.value.estimate, { hours: 4, points: 2, complete: true });
      const change = { id: randomUUID(), taskId: task.id, effectiveOn: on,
        patch: { plannedStartOn: on, plannedEndOn: extension } };
      const preview = await previewChanges(tx, user, { changes: [change], selectedIds: [change.id], from: on, to: extension, asOf });
      assert.ok(preview.ok);
      assert.equal(preview.value.estimates[0].before?.hours, 4);
      assert.equal(preview.value.estimates[0].proposed?.hours, 8);
      const sent = await createTaskPlanProposal(tx, user, { ...change, expectedPlanningVersion: task.planningVersion, requestKey: randomUUID() });
      assert.ok(sent.ok);
      const after = await readTaskPlanning(tx, user, task.id, asOf);
      assert.ok(after.ok);
      assert.equal(after.value.estimate?.hours, 4);
      assert.equal(after.value.plannedEndOn, done);
      assert.equal(after.value.version, task.planningVersion);
      assert.equal(after.value.proposals[0]?.canApprove, false);
      const manager = await readTaskPlanning(tx, { id: f.admin }, task.id, asOf);
      assert.ok(manager.ok);
      assert.equal(manager.value.proposals[0]?.canApprove, true);
      const denied = await readTaskPlanning(tx, { id: f.reviewer }, task.id, asOf);
      assert.deepEqual(denied.ok ? null : denied.code, "FORBIDDEN");
      throw rollback;
    }, { timeout: 25_000 }), (error) => error === rollback);
  });
});
