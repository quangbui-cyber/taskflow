import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { authorizeWorkloadTaskPlan } from "../lib/workload/access";
import { createAssignmentRequest, resolveAssignmentRequest } from "../lib/workload/requests";
import { withReviewTransaction } from "./helpers/workloadReviewFixture";

test("a stale allocation leaves the request pending and batch access checks original author", () =>
  withReviewTransaction(async (tx, ids) => {
    const effectiveOn = new Date("2026-12-20");
    const request = await createAssignmentRequest(tx, { id: ids.lead }, {
      participationId: ids.participation, effectiveOn: "2026-12-20", expectedVersion: 1, requestKey: randomUUID(),
      segments: [{ startsOn: "2026-12-20", endsOn: "2026-12-31", sizingRole: "SUPPORT", intensity: "LIGHT",
        adjustmentFactor: 1, adjustmentReason: null }],
    });
    assert.ok(request.ok);
    await tx.workloadParticipation.update({ where: { id: ids.participation }, data: { version: 2 } });
    const resolution = await resolveAssignmentRequest(tx, { id: ids.admin }, {
      requestId: request.value.id, expectedVersion: 1, requestKey: randomUUID(), outcome: "APPROVED",
    });
    assert.ok(!resolution.ok && resolution.code === "STALE");
    assert.equal((await tx.assignmentRequest.findUniqueOrThrow({ where: { id: request.value.id } })).status, "PENDING");
    assert.equal(await tx.participationSegment.count({ where: { participationId: ids.participation } }), 0);

    const task = await tx.task.findUniqueOrThrow({ where: { id: ids.task } });
    await tx.taskParticipation.create({ data: { taskId: task.id, userId: ids.lead, role: "SUPPORT", intensity: "LIGHT" } });
    assert.ok((await authorizeWorkloadTaskPlan(tx, { id: ids.lead }, { action: "SUBMIT_TASK_PLAN", taskId: task.id })).ok);
    const base = { taskId: task.id, effectiveOn, basePlanningVersion: task.planningVersion, baseTaskUpdatedAt: task.updatedAt, baseRelevantSnapshot: {}, patch: {} };
    const proposal = await tx.taskPlanProposal.create({ data: { ...base, authorId: ids.admin } });
    const draft = await tx.planningDraft.create({ data: { ownerId: ids.lead } });
    const change = await tx.draftChange.create({ data: {
      ...base, draftId: draft.id, originProposalId: proposal.id, originAuthorId: ids.admin, kind: "PLAN",
    } });
    assert.equal((await authorizeWorkloadTaskPlan(tx, { id: ids.admin }, { action: "APPLY_DRAFT_CHANGE", changeId: change.id })).ok, false);
    assert.equal((await tx.task.findUniqueOrThrow({ where: { id: task.id } })).planningVersion, task.planningVersion);
  }));
