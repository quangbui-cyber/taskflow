import assert from "node:assert/strict";
import test from "node:test";
import { isClosedTaskStatus, taskStatusLabel } from "../lib/types";
import { resolveTaskReviewTransition } from "../lib/workload/taskReview";

test("review lane transitions use the current assignee and the task creator", () => {
  const actor = { creatorId: "creator", assigneeId: "assignee" };
  const resolve = (status: string, nextStatus: string, actorId: string, enabled = true, approverName?: string | null) =>
    resolveTaskReviewTransition({ ...actor, status }, { nextStatus, actorId, enabled, approverName });
  assert.deepEqual(resolve("IN_PROGRESS", "WAITING_APPROVAL", "assignee", true, " Khách  "), { kind: "SUBMIT", approverName: "Khách" });
  assert.deepEqual(resolve("IN_PROGRESS", "WAITING_APPROVAL", "assignee"), { kind: "SUBMIT", approverName: null });
  assert.equal(resolve("IN_PROGRESS", "WAITING_APPROVAL", "assignee", false).kind, "DENY");
  assert.equal(resolve("IN_PROGRESS", "WAITING_APPROVAL", "creator").kind, "DENY");
  assert.equal(resolve("IN_PROGRESS", "WAITING_APPROVAL", "assignee", true, "a".repeat(161)).kind, "INVALID");
  assert.equal(resolve("TODO", "WAITING_APPROVAL", "assignee").kind, "DENY");
  assert.equal(resolve("IN_PROGRESS", "DONE", "assignee").kind, "LEGACY");
  assert.equal(resolve("WAITING_APPROVAL", "DONE", "assignee", false).kind, "REVIEW");
  assert.equal(resolve("WAITING_APPROVAL", "DONE", "outsider").kind, "DENY");
  assert.equal(resolve("WAITING_APPROVAL", "CHANGES_REQUESTED", "creator", false).kind, "REVIEW");
  assert.equal(resolve("WAITING_APPROVAL", "DONE", "creator", false).kind, "REVIEW");
  assert.equal(resolve("CHANGES_REQUESTED", "DONE", "creator").kind, "DENY");
  assert.equal(resolve("CHANGES_REQUESTED", "WAITING_APPROVAL", "assignee", false).kind, "SUBMIT");
  assert.equal(resolve("WAITING_APPROVAL", "WAITING_APPROVAL", "assignee").kind, "LEGACY");
  assert.equal(resolve("WAITING_APPROVAL", "CANCELLED", "creator").kind, "DENY");
  assert.equal(isClosedTaskStatus("WAITING_APPROVAL"), false);
  assert.equal(isClosedTaskStatus("CHANGES_REQUESTED"), false);
  assert.equal(isClosedTaskStatus("DONE"), true);
  assert.equal(isClosedTaskStatus("CANCELLED"), true);
  assert.equal(taskStatusLabel("WAITING_APPROVAL"), "Chờ duyệt");
  assert.equal(taskStatusLabel("CHANGES_REQUESTED"), "Cần sửa");
});
