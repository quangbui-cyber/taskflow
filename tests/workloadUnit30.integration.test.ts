import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { addProposalToDraft, applySelectedDraft, createDraft, createTaskPlanProposal, previewDraftSelection } from "../lib/workload/drafts";
import { calculateWorkload } from "../lib/workload/engine";
import { loadCompanyWorkloadInputs } from "../lib/workload/loadData";
import { readTaskPlanning } from "../lib/workload/planningView";
import { mutateTaskWithReview } from "../lib/workload/taskReview";
import { withWorkloadSupportFixture } from "./helpers/workloadSupportFixture";
import { assertWorkloadDatabaseIdentity } from "./helpers/workloadTestDb";

test("an unplanned task can start work while a manager's own party proposal stays pending", async () => {
  await withWorkloadSupportFixture(async (f) => {
    const rollback = new Error("Rollback quick and own party fixture");
    await assert.rejects(f.db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      const task = f.tasks[0];
      const on = f.effectiveOn;
      const admin = { id: f.admin };
      const status = await mutateTaskWithReview(tx, { id: f.lead }, { taskId: task.id, expectedUpdatedAt: task.updatedAt.toISOString(),
        status: "IN_PROGRESS", data: {} });
      assert.ok(status.ok);
      assert.equal(status.current.plannedStartOn, null);
      const proposal = await createTaskPlanProposal(tx, admin, { taskId: task.id, expectedPlanningVersion: task.planningVersion,
        effectiveOn: on, patch: { executionParty: "CLIENT", externalPartyName: "Private outside party" }, requestKey: randomUUID() });
      assert.ok(proposal.ok);
      const read = await readTaskPlanning(tx, admin, task.id);
      assert.ok(read.ok);
      assert.equal(read.value.proposals[0]?.canApprove, false);
      assert.equal(read.value.executionParty, "COMPANY");
      const draft = await createDraft(tx, admin, { requestKey: randomUUID() });
      assert.ok(draft.ok);
      const attached = await addProposalToDraft(tx, admin, { draftId: draft.value.id, expectedDraftVersion: draft.value.version,
        proposalId: proposal.value.id, requestKey: randomUUID() });
      assert.ok(attached.ok);
      const selected = { draftId: draft.value.id, expectedDraftVersion: attached.value.draftVersion,
        selectedChangeIds: [attached.value.id] };
      const preview = await previewDraftSelection(tx, admin, selected);
      assert.ok(preview.ok);
      assert.deepEqual(preview.value.rejected, [{ changeId: attached.value.id, code: "FORBIDDEN" }]);
      const response = await applySelectedDraft(tx, admin, { ...selected, requestKey: randomUUID(), previewToken: preview.value.hash });
      assert.deepEqual(response.ok ? null : response.code, "FORBIDDEN");
      const load = await loadCompanyWorkloadInputs(tx, admin, { from: on, to: on, asOf: new Date(on + "T08:00:00+07:00"), programIds: [f.programId] });
      assert.ok(load.ok);
      assert.ok(calculateWorkload(load).coverage.missingCategories.MISSING_PLANNED_DATES);
      const persisted = await tx.task.findUniqueOrThrow({ where: { id: task.id } });
      assert.equal(persisted.status, "IN_PROGRESS");
      assert.equal(persisted.executionParty, "COMPANY");
      assert.equal(await tx.draftApproval.count({ where: { changeId: attached.value.id } }), 0);
      throw rollback;
    }, { timeout: 25_000 }), (error) => error === rollback);
  });
});
