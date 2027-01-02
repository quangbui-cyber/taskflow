import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { addProposalToDraft, applySelectedDraft, createDraft, createTaskPlanProposal, previewDraftSelection, saveDraft } from "../lib/workload/drafts";
import { addDays, todayVN } from "../lib/workload/timelineDates";
import { withReviewTransaction } from "./helpers/workloadReviewFixture";
import { workloadFixtureFingerprint } from "./helpers/workloadTestDb";

test("future confirmation requires a current preview and keeps the APPLIED revision and native task intact", () =>
  withReviewTransaction(async (tx, ids) => {
    const admin = { id: ids.admin };
    const source = await tx.task.findUniqueOrThrow({ where: { id: ids.task } });
    const effectiveOn = addDays(todayVN(), 6);
    const patch = { plannedStartOn: effectiveOn, plannedEndOn: addDays(effectiveOn, 2) };
    await tx.taskParticipation.createMany({ data: [ids.lead, ids.admin].map((userId) => ({
      taskId: source.id, liveTaskId: source.id, userId, role: "SUPPORT", intensity: "LIGHT",
    })) });
    const official = async () => workloadFixtureFingerprint(await Promise.all([
      tx.task.findUnique({ where: { id: source.id } }),
      tx.taskPlanRevision.findMany({ where: { taskId: source.id, status: "APPLIED" }, orderBy: { id: "asc" } }),
      tx.taskParticipation.findMany({ where: { taskId: source.id }, orderBy: { id: "asc" } }),
    ]));
    const before = await official();
    const create = { taskId: source.id, expectedPlanningVersion: source.planningVersion, effectiveOn, patch };
    const self = await createTaskPlanProposal(tx, admin, { ...create, requestKey: randomUUID() });
    assert.ok(self.ok);
    const ownDraft = await createDraft(tx, admin, { requestKey: randomUUID() });
    assert.ok(ownDraft.ok);
    const ownChange = await addProposalToDraft(tx, admin, { draftId: ownDraft.value.id, expectedDraftVersion: ownDraft.value.version,
      proposalId: self.value.id, requestKey: randomUUID() });
    assert.ok(ownChange.ok);
    const ownInput = { draftId: ownDraft.value.id, expectedDraftVersion: ownChange.value.draftVersion,
      selectedChangeIds: [ownChange.value.id], requestKey: randomUUID(), previewToken: "fresh" };
    const ownPreview = await previewDraftSelection(tx, admin, ownInput);
    assert.ok(ownPreview.ok);
    assert.deepEqual(ownPreview.value.rejected, [{ changeId: ownChange.value.id, code: "FORBIDDEN" }]);
    const ownApply = await applySelectedDraft(tx, admin, { ...ownInput, previewToken: ownPreview.value.hash });
    assert.ok(!ownApply.ok && ownApply.code === "FORBIDDEN");
    const proposal = await createTaskPlanProposal(tx, { id: ids.lead }, { ...create, requestKey: randomUUID() });
    assert.ok(proposal.ok);
    const draft = await createDraft(tx, admin, { requestKey: randomUUID() });
    assert.ok(draft.ok);
    const change = await addProposalToDraft(tx, admin, { draftId: draft.value.id, expectedDraftVersion: draft.value.version,
      proposalId: proposal.value.id, requestKey: randomUUID() });
    assert.ok(change.ok);
    const edited = await saveDraft(tx, admin, { draftId: draft.value.id, expectedDraftVersion: change.value.draftVersion,
      changeId: change.value.id, expectedChangeVersion: change.value.version, requestKey: randomUUID(), effectiveOn, patch });
    assert.ok(edited.ok);
    const stored = await tx.draftChange.findUniqueOrThrow({ where: { id: change.value.id } });
    assert.equal(stored.originAuthorId, ids.lead);
    assert.equal(stored.originProposalId, proposal.value.id);
    const apply = { ...ownInput, draftId: draft.value.id, selectedChangeIds: [edited.value.id],
      expectedDraftVersion: edited.value.draftVersion, requestKey: randomUUID() };
    const noPreview = await applySelectedDraft(tx, admin, { ...apply, previewToken: "" });
    assert.ok(!noPreview.ok && noPreview.code === "PREVIEW_REQUIRED");
    const stale = await applySelectedDraft(tx, admin, { ...apply, previewToken: "old" });
    assert.ok(!stale.ok && stale.code === "STALE");
    assert.equal(await tx.taskPlanRevision.count({ where: { taskId: source.id, status: "APPROVED_FUTURE" } }), 0);
    const preview = await previewDraftSelection(tx, admin, apply);
    assert.ok(preview.ok);
    const confirmedInput = { ...apply, previewToken: preview.value.hash };
    const confirmed = await applySelectedDraft(tx, admin, confirmedInput);
    assert.ok(confirmed.ok);
    assert.equal(confirmed.value.status, "APPLIED");
    assert.deepEqual(await applySelectedDraft(tx, admin, confirmedInput), confirmed);
    const future = await tx.taskPlanRevision.findUniqueOrThrow({ where: { id: confirmed.value.revisionIds[0] } });
    assert.equal(future.status, "APPROVED_FUTURE");
    assert.equal(future.activatedOn, null);
    assert.equal(future.validFrom, null);
    assert.equal(future.originAuthorId, ids.lead);
    assert.equal(future.approvedBy, ids.admin);
    assert.equal(await tx.draftApproval.count({ where: { changeId: edited.value.id } }), 1);
    assert.equal(await official(), before);
  }));
