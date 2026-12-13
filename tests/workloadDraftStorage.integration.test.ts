import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { addDraftChange, cancelPlanningDraft, createDraft, createTaskPlanProposal, saveDraft, withdrawTaskPlanProposal } from "../lib/workload/drafts";
import { addDays, todayVN } from "../lib/workload/timelineDates";
import { withReviewTransaction } from "./helpers/workloadReviewFixture";
import { workloadFixtureFingerprint } from "./helpers/workloadTestDb";

test("proposal and draft storage whitelist fields, preserve authors and sources, and support retries and withdrawal", () =>
  withReviewTransaction(async (tx, ids) => {
    const admin = { id: ids.admin };
    const participant = { id: ids.lead };
    const effectiveOn = addDays(todayVN(), 7);
    const task = await tx.task.findUniqueOrThrow({ where: { id: ids.task } });
    await tx.taskParticipation.create({ data: { taskId: task.id, liveTaskId: task.id, userId: ids.lead,
      role: "SUPPORT", intensity: "MEDIUM" } });
    const snapshot = async () => workloadFixtureFingerprint(await Promise.all([
      tx.task.findUnique({ where: { id: task.id } }),
      tx.taskParticipation.findMany({ where: { taskId: task.id } }),
      tx.workloadParticipation.findMany({ where: { programId: ids.program }, include: { segments: true } }),
      tx.taskPlanRevision.findMany({ where: { taskId: task.id } }),
    ]));
    const before = await snapshot();
    const dates = { plannedStartOn: effectiveOn, plannedEndOn: addDays(effectiveOn, 3) };
    const input = { taskId: task.id, expectedPlanningVersion: task.planningVersion, requestKey: randomUUID(), effectiveOn, patch: dates };
    const invalid = await createTaskPlanProposal(tx, participant, { ...input, patch: { ...dates, hours: 20 } });
    assert.ok(!invalid.ok && invalid.code === "INVALID");
    const unauthorized = await createTaskPlanProposal(tx, { id: ids.outsider }, input);
    assert.ok(!unauthorized.ok && unauthorized.code === "FORBIDDEN");
    const proposal = await createTaskPlanProposal(tx, participant, input);
    assert.ok(proposal.ok && proposal.value.status === "PENDING");
    assert.deepEqual(await createTaskPlanProposal(tx, participant, input), proposal);
    const changedReplay = await createTaskPlanProposal(tx, participant, { ...input, patch: { ...dates, workTypeCode: "FIXTURE" } });
    assert.ok(!changedReplay.ok && changedReplay.code === "STALE");
    const draftKey = { requestKey: randomUUID() };
    const draft = await createDraft(tx, admin, draftKey);
    assert.ok(draft.ok);
    assert.deepEqual(await createDraft(tx, admin, draftKey), draft);
    const direct = await addDraftChange(tx, admin, { ...input, requestKey: randomUUID(), draftId: draft.value.id,
      expectedDraftVersion: draft.value.version });
    assert.ok(direct.ok);
    const write = { draftId: draft.value.id, expectedDraftVersion: direct.value.draftVersion, changeId: direct.value.id,
      expectedChangeVersion: direct.value.version, effectiveOn, requestKey: randomUUID(),
      patch: { ...dates, plannedEndOn: addDays(effectiveOn, 4) } };
    const saved = await saveDraft(tx, admin, write);
    assert.ok(saved.ok);
    assert.deepEqual(await saveDraft(tx, admin, write), saved);
    const stale = await saveDraft(tx, admin, { ...write, requestKey: randomUUID() });
    assert.ok(!stale.ok && stale.code === "STALE");
    assert.equal((await withdrawTaskPlanProposal(tx, admin, { proposalId: proposal.value.id, expectedVersion: proposal.value.version })).ok, false);
    const cancelled = await withdrawTaskPlanProposal(tx, participant, { proposalId: proposal.value.id, expectedVersion: proposal.value.version });
    assert.ok(cancelled.ok && cancelled.value.status === "CANCELLED");
    const cancelledDraft = await cancelPlanningDraft(tx, admin, { draftId: draft.value.id, expectedVersion: saved.value.draftVersion });
    assert.ok(cancelledDraft.ok && cancelledDraft.value.status === "CANCELLED");
    assert.equal(await snapshot(), before);
  }));
