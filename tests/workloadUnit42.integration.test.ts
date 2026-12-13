import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { mutateTaskWithReview } from "../lib/workload/taskReview";
import { withReviewTransaction } from "./helpers/workloadReviewFixture";
import { withWorkloadSupportFixture } from "./helpers/workloadSupportFixture";
import { assertWorkloadDatabaseIdentity } from "./helpers/workloadTestDb";

test("project actions record one review cycle per submission and keep progress editable when the flag is off", () =>
  withReviewTransaction(async (tx, ids) => {
    const source = await tx.task.update({ where: { id: ids.task }, data: { status: "IN_PROGRESS", assigneeId: ids.lead, completedAt: null } });
    const submit = { taskId: source.id, expectedUpdatedAt: source.updatedAt.toISOString(), status: "WAITING_APPROVAL",
      reviewApproverName: " Người duyệt ", data: {} };
    const forged = { id: ids.outsider, role: "ADMIN" };
    assert.equal((await mutateTaskWithReview(tx, forged, submit)).ok, false);
    const selfAssign = await mutateTaskWithReview(tx, { id: ids.admin }, { ...submit, data: { assigneeId: ids.admin } });
    assert.equal(selfAssign.ok, false);
    const submitted = await mutateTaskWithReview(tx, { id: ids.lead }, submit);
    assert.ok(submitted.ok && !submitted.replay);
    assert.equal(submitted.current.reviewApproverName, "Người duyệt");
    assert.equal(submitted.current.completedAt, null);
    const retry = await mutateTaskWithReview(tx, { id: ids.lead }, submit);
    assert.ok(retry.ok && retry.replay);
    assert.equal(await tx.taskReviewTransition.count({ where: { taskId: ids.task } }), 1);
    process.env.WORKLOAD_PLANNING_ENABLED = "false";
    const feedback = { taskId: ids.task, status: "CHANGES_REQUESTED", expectedUpdatedAt: submitted.current.updatedAt.toISOString(), data: {} };
    assert.equal((await mutateTaskWithReview(tx, { id: ids.lead }, feedback)).ok, false);
    const returned = await mutateTaskWithReview(tx, { id: ids.admin }, feedback);
    assert.ok(returned.ok);
    assert.equal(returned.current.reviewCycleId, submitted.current.reviewCycleId);
    assert.equal(returned.current.completedAt, null);
    const resubmitted = await mutateTaskWithReview(tx, { id: ids.lead }, { taskId: ids.task, status: "WAITING_APPROVAL",
      expectedUpdatedAt: returned.current.updatedAt.toISOString(), data: { order: 17 } });
    assert.ok(resubmitted.ok);
    assert.notEqual(resubmitted.current.reviewCycleId, submitted.current.reviewCycleId);
    assert.equal(resubmitted.current.reviewApproverName, null);
    assert.equal(resubmitted.current.order, 17);
    const finished = await mutateTaskWithReview(tx, { id: ids.lead }, { taskId: ids.task, status: "DONE",
      expectedUpdatedAt: resubmitted.current.updatedAt.toISOString(), data: {} });
    assert.ok(finished.ok && finished.current.completedAt instanceof Date);
    assert.equal(await tx.taskReviewTransition.count({ where: { taskId: ids.task } }), 4);
  }));

test("CRM native permissions apply independently and the system can cancel a queued task with history", () =>
  withReviewTransaction(async (tx, ids) => {
    const previous = process.env.CRM_ENABLED;
    process.env.CRM_ENABLED = "true";
    try {
      const client = await tx.client.create({ data: { name: "Review fixture " + randomUUID() } });
      const task = await tx.task.create({ data: { title: "CRM review fixture", clientId: client.id, creatorId: ids.admin,
        assigneeId: ids.admin, status: "IN_PROGRESS" } });
      const input = { taskId: task.id, expectedUpdatedAt: task.updatedAt.toISOString(), status: "WAITING_APPROVAL", data: {} };
      assert.equal((await mutateTaskWithReview(tx, { id: ids.outsider }, input)).ok, false);
      const saved = await mutateTaskWithReview(tx, { id: ids.admin }, input);
      assert.ok(saved.ok);
      assert.equal(saved.current.completedAt, null);
      await tx.task.update({ where: { id: task.id }, data: { status: "CANCELLED", closedReason: "Fixture lifecycle" } });
      const system = await tx.taskReviewTransition.findFirstOrThrow({ where: { taskId: task.id, toStatus: "CANCELLED" } });
      assert.equal(system.reason, "Fixture lifecycle");
      assert.equal(system.actorId, null);
      assert.equal(system.reviewCycleId, saved.current.reviewCycleId);
      assert.equal((await tx.task.findUniqueOrThrow({ where: { id: task.id } })).completedAt, null);
      const checks = await tx.$queryRaw<{ name: string }[]>`
        SELECT conname AS name FROM pg_constraint
        WHERE conname IN ('Task_review_cycle_check','Task_review_approver_name_check','TaskReviewTransition_actor_check')
        ORDER BY conname
      `;
      assert.equal(checks.length, 3);
    } finally {
      if (previous === undefined) delete process.env.CRM_ENABLED; else process.env.CRM_ENABLED = previous;
    }
  }));

test("competing project updates serialize the transition and repeated submission records one history entry", async () => {
  await withWorkloadSupportFixture(async (f) => {
    const [task] = f.tasks;
    const ready = await f.db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      return tx.task.update({ where: { id: task.id }, data: { status: "IN_PROGRESS" } });
    });
    const command = { taskId: task.id, expectedUpdatedAt: ready.updatedAt.toISOString(), status: "WAITING_APPROVAL", data: {} };
    const [a, b] = await Promise.all([
      mutateTaskWithReview(f.db, { id: f.lead }, command),
      mutateTaskWithReview(f.db, { id: f.lead }, command),
    ]);
    assert.ok(a.ok && b.ok);
    assert.deepEqual([a.replay, b.replay].sort(), [false, true]);
    assert.equal(await f.db.taskReviewTransition.count({ where: { taskId: task.id } }), 1);
  });
});
