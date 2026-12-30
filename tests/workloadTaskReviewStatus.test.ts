import assert from "node:assert/strict";
import test from "node:test";
import { computePerf } from "../lib/performance";
import { validateWorkloadPolicy } from "../lib/workload/settings";
import { taskLaneStatuses, taskStatusChoices } from "../lib/workload/taskReviewRules";
import { buildTaskChatMessage } from "../lib/taskChatMessage";
import { taskGoogleChatMessage } from "../lib/taskGoogleChat";
import { isClosedTaskStatus } from "../lib/types";

test("open review lanes retain the native labels, overdue status, and current role choices", () => {
  const review = { status: "WAITING_APPROVAL", assigneeId: "worker", creator: { id: "owner", name: "Owner", avatarUrl: null } };
  assert.equal(taskLaneStatuses(false).length, 3);
  assert.deepEqual(taskLaneStatuses(true).map(({ key }) => key), ["TODO", "IN_PROGRESS", "WAITING_APPROVAL", "CHANGES_REQUESTED", "DONE"]);
  assert.deepEqual(taskStatusChoices(review, "worker", false).map(({ key }) => key), ["WAITING_APPROVAL", "DONE"]);
  assert.deepEqual(taskStatusChoices(review, "owner", false).map(({ key }) => key), ["WAITING_APPROVAL", "CHANGES_REQUESTED", "DONE"]);
  assert.equal(isClosedTaskStatus("CHANGES_REQUESTED"), false);
  const report = computePerf([
    { status: "WAITING_APPROVAL", completedAt: null, dueDate: new Date("2000-01-01") },
    { status: "CHANGES_REQUESTED", completedAt: null, dueDate: null },
  ]);
  assert.equal(report.overdueOpen, 1);
  assert.equal(report.inProgress, 1);
  assert.equal(report.onTime, 0);
  assert.equal(report.late, 0);
});

test("both chat renderers use the canonical Task statuses without marking review complete", () => {
  const classic = buildTaskChatMessage("Project", "task", "https://local.test", {
    event: "status", title: "Fixture", status: "CHANGES_REQUESTED", previousStatus: "WAITING_APPROVAL", assignee: "A", actor: "B",
  });
  const current = taskGoogleChatMessage({ event: "status_changed", taskId: "task", projectName: "Project", title: "Fixture",
    status: "CHANGES_REQUESTED", previousStatus: "WAITING_APPROVAL", assigneeName: "A", actorName: "B", dueDate: null, url: null });
  for (const message of [classic, current]) {
    assert.match(message.fallbackText ?? "", /Chờ duyệt.*Cần sửa/);
    assert.doesNotMatch(JSON.stringify(message), /WAITING_APPROVAL|CHANGES_REQUESTED/);
  }
  const policy = { monthlyPoints: [], actualCapacity: [], calendarVersionIds: [], hoursToPoints: null,
    staffing: { allowedLevels: [] }, onboardingTemplates: [] };
  assert.equal(validateWorkloadPolicy(policy), true);
  assert.equal(validateWorkloadPolicy({ ...policy, approvalWaitDays: null }), true);
  assert.equal(validateWorkloadPolicy({ ...policy, approvalWaitDays: 0 }), true);
  assert.equal(validateWorkloadPolicy({ ...policy, approvalWaitDays: -1 }), false);
  assert.equal(validateWorkloadPolicy({ ...policy, approvalWaitDays: 1.5 }), false);
});
