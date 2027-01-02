import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { appendSupportReview, getCompletionSuggestions, recordSupportSignal } from "../lib/workload/reviews";
import { cancelOwnRequest, createAssignmentRequest, resolveAssignmentRequest } from "../lib/workload/requests";
import { withReviewTransaction } from "./helpers/workloadReviewFixture";

test("weekly review adds evidence and closes follow-up without changing workload", () => withReviewTransaction(async (tx, ids) => {
  const when = new Date("2026-12-01");
  const segment = await tx.participationSegment.create({ data: {
    participationId: ids.participation, startsOn: when, endsOn: new Date("2026-12-31"), sizingRole: "LEAD", intensity: "MEDIUM",
  } });
  const decision = await tx.supportDecision.create({ data: {
    programId: ids.program, afterRevisionIds: [segment.id], effectiveOn: when,
  } });
  const command = { decisionId: decision.id, expectedVersion: 1, idempotencyKey: randomUUID(), kind: "UNCHANGED" } as const;
  assert.equal((await appendSupportReview(tx, { id: ids.lead }, command)).ok, false);
  const first = await appendSupportReview(tx, { id: ids.admin }, command);
  assert.ok(first.ok);
  assert.deepEqual(await appendSupportReview(tx, { id: ids.admin }, command), first);
  assert.equal((await tx.supportDecision.findUniqueOrThrow({ where: { id: decision.id } })).followUp, "OPEN");
  const end = await appendSupportReview(tx, { id: ids.admin }, { ...command, expectedVersion: 2, kind: "CLOSE", idempotencyKey: randomUUID() });
  assert.ok(end.ok);
  assert.equal((await tx.supportDecision.findUniqueOrThrow({ where: { id: decision.id } })).followUp, "CLOSED");
  assert.equal(await tx.supportReview.count({ where: { decisionId: decision.id } }), 2);
  assert.equal(first.value.evidenceRef, JSON.stringify([segment.id]));
  assert.deepEqual(await tx.participationSegment.findUnique({ where: { id: segment.id } }), segment);
  assert.equal((await tx.task.findUniqueOrThrow({ where: { id: ids.task } })).assigneeId, ids.admin);
  assert.ok((await recordSupportSignal(tx, { id: ids.lead }, { programId: ids.program, reason: "Cần hỗ trợ" })).ok);
  assert.equal((await recordSupportSignal(tx, { id: ids.outsider }, { programId: ids.program, reason: "Ngoài dự án" })).ok, false);

  const scope = await tx.workloadScope.create({ data: { programId: ids.program, title: "Scope" } });
  await tx.scopeResponsibility.createMany({ data: (["EXECUTE", "COORDINATE"] as const).map((kind) => ({
    kind, scopeId: scope.id, participationId: ids.participation, startsOn: when, endsOn: new Date("2026-12-31"),
  })) });
  const suggestions = () => getCompletionSuggestions(tx, { id: ids.admin }, { programId: ids.program, on: "2026-12-13" });
  assert.deepEqual(await suggestions(), { ok: true, value: [] });
  await tx.scopeTask.create({ data: { scopeId: scope.id, taskId: ids.task, sourceSnapshot: { taskId: ids.task } } });
  assert.deepEqual(await suggestions(), { ok: true, value: [] });
  await tx.taskParticipation.create({ data: { taskId: ids.task, userId: ids.lead, role: "LEAD", intensity: "MEDIUM" } });
  const complete = await suggestions();
  assert.ok(complete.ok);
  assert.deepEqual(complete.value[0].retained.map((item) => item.kind), ["COORDINATE"]);
  await tx.task.update({ where: { id: ids.task }, data: { status: "IN_PROGRESS" } });
  assert.deepEqual(await suggestions(), { ok: true, value: [] });
}));

test("pending and cancellation leave allocations untouched and approval writes them with the request", () =>
  withReviewTransaction(async (tx, ids) => {
    const who = { id: ids.lead };
    const data = {
      participationId: ids.participation, effectiveOn: "2026-12-20", expectedVersion: 1, requestKey: randomUUID(),
      segments: [{ startsOn: "2026-12-20", endsOn: "2026-12-31", sizingRole: "SUPPORT", intensity: "MEDIUM",
        adjustmentFactor: 1, adjustmentReason: null }] as const,
    };
    assert.equal((await createAssignmentRequest(tx, { id: ids.outsider }, data)).ok, false);
    const created = await createAssignmentRequest(tx, who, data);
    assert.ok(created.ok);
    assert.deepEqual(await createAssignmentRequest(tx, who, data), created);
    assert.equal(await tx.participationSegment.count({ where: { participationId: ids.participation } }), 0);
    const key = { requestId: created.value.id, expectedVersion: 1, requestKey: randomUUID() };
    assert.equal((await cancelOwnRequest(tx, { id: ids.admin }, key)).ok, false);
    assert.ok((await cancelOwnRequest(tx, who, key)).ok);
    assert.equal(await tx.participationSegment.count({ where: { participationId: ids.participation } }), 0);

    const second = await createAssignmentRequest(tx, who, { ...data, requestKey: randomUUID() });
    assert.ok(second.ok);
    const decision = { requestId: second.value.id, expectedVersion: 1, requestKey: randomUUID(), outcome: "APPROVED" } as const;
    assert.equal((await resolveAssignmentRequest(tx, who, decision)).ok, false);
    assert.equal((await resolveAssignmentRequest(tx, { id: ids.admin }, { ...decision, outcome: "REJECTED" })).ok, false);
    const saved = await resolveAssignmentRequest(tx, { id: ids.admin }, decision);
    assert.ok(saved.ok);
    assert.equal(saved.value.status, "APPROVED");
    assert.deepEqual(await resolveAssignmentRequest(tx, { id: ids.admin }, decision), saved);
    assert.equal(await tx.participationSegment.count({ where: { participationId: ids.participation } }), 1);
  }));
