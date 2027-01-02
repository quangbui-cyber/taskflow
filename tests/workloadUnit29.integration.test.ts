import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { addProposalToDraft, applySelectedDraft, createDraft, createTaskPlanProposal, previewDraftSelection } from "../lib/workload/drafts";
import { ensureOfficialPlanningSnapshot } from "../lib/workload/officialReadBoundary";
import { resolveAppliedPlanAt, resolveApprovedForecastPlanAt } from "../lib/workload/revisionResolver";
import { proposeDependencyChange } from "../lib/workload/scheduling";
import { addDays } from "../lib/workload/timelineDates";
import { withWorkloadSupportFixture } from "./helpers/workloadSupportFixture";
import { assertWorkloadDatabaseIdentity } from "./helpers/workloadTestDb";

test("future party and dependency use one revision and activate at D without changing D-1", async () => {
  await withWorkloadSupportFixture(async (f) => {
    const rollback = new Error("Rollback future plan fixture");
    await assert.rejects(f.db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      const [predecessor, successor] = f.tasks;
      const on = f.effectiveOn;
      const author = { id: f.lead };
      const admin = { id: f.admin };
      const fresh = (patch: unknown) => ({ taskId: successor.id, expectedPlanningVersion: successor.planningVersion,
        patch, effectiveOn: on, requestKey: randomUUID() });
      const calendar = await tx.workCalendarVersion.create({ data: {
        projectId: f.projectId, effectiveFrom: new Date(on), version: 1, weekdays: [1, 2, 3, 4, 5], exceptions: [],
      } });
      const party = await createTaskPlanProposal(tx, author, fresh({ executionParty: "SUPPLIER", externalPartyName: " Private supplier " }));
      const dependency = await proposeDependencyChange(tx, author, fresh({
        operation: "UPSERT_DEPENDENCY", predecessorId: predecessor.id, successorId: successor.id, type: "FS",
        lagWorkingDays: 0, calendarVersionId: calendar.id, edgeId: null, expectedEdgeVersion: null,
      }));
      assert.ok(party.ok && dependency.ok);
      const draft = await createDraft(tx, admin, { requestKey: randomUUID() });
      assert.ok(draft.ok);
      const selectedChangeIds = [];
      let version = draft.value.version;
      for (const proposalId of [party.value.id, dependency.value.id]) {
        const attached = await addProposalToDraft(tx, admin, { draftId: draft.value.id, expectedDraftVersion: version,
          proposalId, requestKey: randomUUID() });
        assert.ok(attached.ok);
        selectedChangeIds.push(attached.value.id);
        version = attached.value.draftVersion;
      }
      const input = { draftId: draft.value.id, expectedDraftVersion: version, selectedChangeIds };
      const preview = await previewDraftSelection(tx, admin, input);
      assert.ok(preview.ok);
      assert.equal(preview.value.rejected.length, 0);
      assert.ok(!JSON.stringify(preview.value).includes("Private supplier"));
      const receipt = await applySelectedDraft(tx, admin, { ...input, requestKey: randomUUID(), previewToken: preview.value.hash });
      assert.ok(receipt.ok);
      assert.equal(receipt.value.revisionIds.length, 1);
      assert.ok(receipt.value.outcomes.every(({ code }) => code === "APPROVED_FUTURE"));
      const [revisionId] = receipt.value.revisionIds;
      const beforeDay = addDays(on, -1);
      const baseline = await resolveAppliedPlanAt(tx, successor.id, beforeDay);
      assert.ok(baseline);
      assert.equal((await resolveAppliedPlanAt(tx, successor.id, on))?.id, baseline.id);
      assert.equal((await resolveApprovedForecastPlanAt(tx, successor.id, on))?.revision.id, revisionId);
      assert.equal(await tx.taskDependency.count({ where: { successorId: successor.id } }), 0);
      assert.equal((await tx.task.findUniqueOrThrow({ where: { id: successor.id } })).executionParty, "COMPANY");
      const result = await ensureOfficialPlanningSnapshot(tx, { taskIds: [successor.id], asOf: new Date(on + "T08:00:00+07:00") });
      assert.equal(result[0]?.status, "APPLIED");
      const live = await tx.task.findUniqueOrThrow({ where: { id: successor.id } });
      assert.equal(live.executionParty, "SUPPLIER");
      assert.equal(live.externalPartyName, "Private supplier");
      assert.equal(live.assigneeId, f.lead);
      assert.equal((await resolveAppliedPlanAt(tx, successor.id, beforeDay))?.id, baseline.id);
      assert.equal((await resolveAppliedPlanAt(tx, successor.id, on))?.id, revisionId);
      assert.equal(await tx.taskDependency.count({ where: { predecessorId: predecessor.id, successorId: successor.id } }), 1);
      assert.equal(await tx.workloadAudit.count({ where: { entityId: revisionId, kind: "REVISION_ACTIVATED" } }), 1);
      throw rollback;
    }, { timeout: 25_000 }), (error) => error === rollback);
  });
});
