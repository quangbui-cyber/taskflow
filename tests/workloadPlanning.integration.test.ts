import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { addProposalToDraft, applySelectedDraft, createDraft, createTaskPlanProposal, previewDraftSelection } from "../lib/workload/drafts";
import { resolveAppliedPlanAt } from "../lib/workload/revisionResolver";
import { mutateTaskWithReview } from "../lib/workload/taskReview";
import { addDays, todayVN } from "../lib/workload/timelineDates";
import { withWorkloadSupportFixture } from "./helpers/workloadSupportFixture";
import { assertWorkloadDatabaseIdentity } from "./helpers/workloadTestDb";

test("the server checks a real preview hash, applies an eligible task group and keeps stale groups pending", async () => {
  await withWorkloadSupportFixture(async (f) => {
    const rollback = new Error("Rollback draft apply fixture");
    await assert.rejects(f.db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      const on = todayVN();
      const [selected, stale] = f.tasks;
      const admin = { id: f.admin };
      const draft = await createDraft(tx, admin, { requestKey: randomUUID() });
      assert.ok(draft.ok);
      let version = draft.value.version;
      const changes = [];
      for (const task of [selected, stale]) {
        const proposal = await createTaskPlanProposal(tx, { id: f.lead }, {
          taskId: task.id, expectedPlanningVersion: task.planningVersion, effectiveOn: on, requestKey: randomUUID(),
          patch: { plannedStartOn: on, plannedEndOn: addDays(on, 2) },
        });
        assert.ok(proposal.ok);
        const attach = await addProposalToDraft(tx, admin, { draftId: draft.value.id, expectedDraftVersion: version,
          proposalId: proposal.value.id, requestKey: randomUUID() });
        assert.ok(attach.ok);
        changes.push(attach.value.id);
        version = attach.value.draftVersion;
      }
      await tx.task.update({ where: { id: stale.id }, data: { assigneeId: f.helper } });
      const request = { draftId: draft.value.id, expectedDraftVersion: version, selectedChangeIds: changes };
      const preview = await previewDraftSelection(tx, admin, request);
      assert.ok(preview.ok);
      assert.deepEqual(preview.value.rejected, [{ changeId: changes[1], code: "STALE" }]);
      assert.equal(await tx.draftApproval.count({ where: { changeId: { in: changes } } }), 0);
      const wrong = await applySelectedDraft(tx, admin, { ...request, requestKey: randomUUID(), previewToken: "stale" });
      assert.equal(wrong.ok ? null : wrong.code, "STALE");
      assert.equal(await tx.draftApproval.count({ where: { changeId: { in: changes } } }), 0);

      const progress = await mutateTaskWithReview(tx, { id: f.lead }, {
        taskId: selected.id, expectedUpdatedAt: selected.updatedAt.toISOString(),
        data: { result: "Native update while pending" }, status: "IN_PROGRESS",
      });
      assert.ok(progress.ok);
      const command = { ...request, requestKey: randomUUID(), previewToken: preview.value.hash };
      const applied = await applySelectedDraft(tx, admin, command);
      assert.ok(applied.ok);
      assert.equal(applied.value.status, "PARTIALLY_APPLIED");
      assert.deepEqual(applied.value.outcomes, [
        { changeId: changes[1], code: "STALE" }, { changeId: changes[0], code: "APPLIED" },
      ]);
      const live = await tx.task.findUniqueOrThrow({ where: { id: selected.id } });
      assert.equal(live.result, "Native update while pending");
      assert.equal(live.status, "IN_PROGRESS");
      assert.equal(live.planningVersion, selected.planningVersion + 1);
      assert.equal((await resolveAppliedPlanAt(tx, selected.id, on))?.id, applied.value.revisionIds[0]);
      assert.equal((await tx.draftChange.findUniqueOrThrow({ where: { id: changes[1] } })).status, "PENDING");
      assert.deepEqual(await applySelectedDraft(tx, admin, command), applied);
      assert.equal(await tx.draftApproval.count({ where: { changeId: { in: changes } } }), 1);
      throw rollback;
    }, { timeout: 25_000 }), (error) => error === rollback);
  });
});
