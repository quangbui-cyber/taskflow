import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { addProposalToDraft, applySelectedDraft, createDraft, createTaskPlanProposal } from "../../lib/workload/drafts";
import type { WorkloadWriteDb } from "../../lib/workload/programMutation";

export async function approveActivationFixture(db: WorkloadWriteDb, input: {
  taskId: string; authorId: string; approverId: string; on: string; end: string; participantId?: string; unschedule?: boolean;
}) {
  const task = await db.task.findUniqueOrThrow({ where: { id: input.taskId } });
  const author = { id: input.authorId };
  const reviewer = { id: input.approverId };
  const draft = await createDraft(db, reviewer, { requestKey: randomUUID() });
  assert.ok(draft.ok);
  const proposal = await createTaskPlanProposal(db, author, {
    taskId: task.id, expectedPlanningVersion: task.planningVersion, effectiveOn: input.on, requestKey: randomUUID(),
    patch: { plannedStartOn: input.unschedule ? null : input.on, plannedEndOn: input.unschedule ? null : input.end, workTypeCode: "STAGE",
      ...(input.participantId ? { participants: [{ userId: input.participantId, role: "SUPPORT", intensity: "LIGHT",
        templateOverrideId: null, overrideReason: null, intervals: [{ startsOn: input.on, endsOn: input.end,
          intensity: "LIGHT", overrideRate: 0, reason: "Fixture rate" }] }] } : {}),
    },
  });
  assert.ok(proposal.ok);
  const change = await addProposalToDraft(db, reviewer, { draftId: draft.value.id, expectedDraftVersion: draft.value.version,
    proposalId: proposal.value.id, requestKey: randomUUID() });
  assert.ok(change.ok);
  const result = await applySelectedDraft(db, reviewer, { draftId: draft.value.id, expectedDraftVersion: change.value.draftVersion,
    selectedChangeIds: [change.value.id], previewToken: "test-confirmation", requestKey: randomUUID() },
  async () => ({ hash: "test-confirmation", coverage: "COMPLETE", conflicts: [] }));
  assert.ok(result.ok);
  return result.value.revisionIds[0];
}
