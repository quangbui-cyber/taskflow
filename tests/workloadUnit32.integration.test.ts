import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { queryBalanceChangeRequests } from "../lib/workload/balanceWeekly";
import { saveParticipationSegments } from "../lib/workload/participations";
import { cancelOwnRequest, createAssignmentRequest, resolveAssignmentRequest } from "../lib/workload/requests";
import { appendSupportReview, getCompletionSuggestions } from "../lib/workload/reviews";
import { saveScope } from "../lib/workload/scopes";
import { planSupportDecision } from "../lib/workload/supportDecisions";
import { balanceSegment, from, middle, to, withWorkloadBalanceFixture } from "./helpers/workloadBalanceFixture";

test("review rights and CAS hold while an Admin's own change request can only be withdrawn", () =>
  withWorkloadBalanceFixture(async (f) => {
    const actor = { id: f.admin };
    const result = await planSupportDecision(f.db, actor, f.decision);
    assert.ok(result.ok);
    const decisionId = result.value.id;
    const input = { decisionId, expectedVersion: result.value.version, kind: "UNCHANGED" as const, idempotencyKey: randomUUID() };
    const denied = await appendSupportReview(f.db, { id: f.lead }, input);
    assert.ok(!denied.ok && denied.code === "FORBIDDEN");
    assert.ok((await appendSupportReview(f.db, actor, input)).ok);
    const stale = await appendSupportReview(f.db, actor, { ...input, kind: "CLOSE", idempotencyKey: randomUUID() });
    assert.ok(!stale.ok && stale.code === "STALE");
    assert.equal(await f.db.supportReview.count({ where: { decisionId } }), 1);

    const scope = await saveScope(f.db, actor, { programId: f.programId, expectedProgramVersion: result.value.programVersion,
      scopeId: null, expectedVersion: 0, title: "Mảng trống", requestKey: randomUUID(), effectiveOn: middle,
      responsibilities: [{ kind: "EXECUTE", participationId: f.main.id, startsOn: middle, endsOn: to }] });
    assert.ok(scope.ok);
    const suggestions = await getCompletionSuggestions(f.db, actor, { programId: f.programId, on: middle });
    assert.ok(suggestions.ok);
    assert.ok(!suggestions.value.some(({ id }) => id === scope.value.id));

    const assign = await saveParticipationSegments(f.db, actor, { programId: f.programId,
      expectedProgramVersion: scope.value.programVersion, requestKey: randomUUID(), participationId: null, expectedVersion: 0,
      phase: "DELIVERY", assignee: { kind: "PERSON", userId: f.admin }, requiredLevel: "AM",
      effectiveOn: from, segments: [balanceSegment(from, to, "LEAD", "LIGHT")] });
    assert.ok(assign.ok);
    const request = { participationId: assign.value.id, expectedVersion: assign.value.version, effectiveOn: middle,
      segments: [balanceSegment(middle, to, "LEAD", "MEDIUM")], requestKey: randomUUID(), reason: "Đổi mức từ ngày 16" };
    const created = await createAssignmentRequest(f.db, actor, request);
    const duplicate = await createAssignmentRequest(f.db, actor, { ...request, requestKey: randomUUID() });
    assert.ok(created.ok && duplicate.ok);
    assert.equal(duplicate.value.id, created.value.id);
    const current = await queryBalanceChangeRequests(f.db, actor, f.programId);
    assert.ok(current.ok);
    const row = current.value.find(({ id }) => id === created.value.id);
    assert.equal(row?.canApprove, false);
    assert.equal(row?.canCancel, true);
    assert.equal(row?.reason, request.reason);
    const self = await resolveAssignmentRequest(f.db, actor, { requestId: created.value.id, expectedVersion: created.value.version,
      requestKey: randomUUID(), outcome: "APPROVED" });
    assert.ok(!self.ok && self.code === "FORBIDDEN");
    assert.equal((await f.db.workloadParticipation.findUniqueOrThrow({ where: { id: assign.value.id } })).version, assign.value.version);
    const cancel = await cancelOwnRequest(f.db, actor, { requestId: created.value.id, expectedVersion: created.value.version, requestKey: randomUUID() });
    assert.ok(cancel.ok && cancel.value.status === "CANCELLED");
  }));
