import assert from "node:assert/strict";
import { test } from "node:test";
import { notificationLink } from "../lib/notificationLink";

const row = { projectId: null, taskId: null, recognitionId: null, meetingId: null };

test("meeting items open the calendar, the recap or the recorder", () => {
  const meeting = { ...row, meetingId: "m1" };
  for (const type of ["MEETING_INVITED", "MEETING_UPDATED", "MEETING_CANCELLED", "MEETING_RESPONSE", "MEETING_REMINDER"]) {
    assert.equal(notificationLink({ ...meeting, type }), "/meetings?focus=m1#meeting-m1", type);
  }
  for (const type of ["MEETING_RECAP_READY", "MEETING_RECAP_FAILED", "MEETING_RECAP_SHARED"]) {
    assert.equal(notificationLink({ ...meeting, type }), "/meetings/m1/recap", type);
  }
  assert.equal(notificationLink({ ...meeting, type: "MEETING_RECAP_PROMPT" }), "/meetings/m1/recap?record=1");
  assert.equal(notificationLink({ ...row, type: "MEETING_REMINDER" }), "/meetings");
  assert.equal(notificationLink({ ...row, type: "MEETING_INVITED" }), null);
});

test("other items open their own page", () => {
  assert.equal(notificationLink({ ...row, type: "LEAVE_REQUEST" }), "/leave");
  assert.equal(notificationLink({ ...row, type: "LEAVE_DECISION" }), "/leave");
  for (const type of ["FINANCE_APPROVAL_REQUEST", "FINANCE_APPROVAL_DECISION"]) {
    assert.equal(notificationLink({ ...row, type, projectId: "p1" }), "/projects/p1?tab=finance", type);
  }
  for (const type of ["RECOGNITION_RECEIVED", "RECOGNITION_COMMENT"]) {
    assert.equal(notificationLink({ ...row, type, recognitionId: "r1" }), "/recognition?focus=r1#recognition-r1", type);
  }
  for (const type of ["TASK_ASSIGNED", "TASK_COMPLETED", "TASK_UPDATED", "TASK_FOLLOW", "COMMENT", "COMMENT_MENTION", "DEADLINE_REMINDER"]) {
    assert.equal(notificationLink({ ...row, type, projectId: "p1", taskId: "t1" }), "/projects/p1?task=t1", type);
  }
  assert.equal(notificationLink({ ...row, type: "TASK_ASSIGNED", projectId: "p1" }), "/projects/p1");
  assert.equal(notificationLink({ ...row, type: "BIRTHDAY_GREETING" }), null);
});
