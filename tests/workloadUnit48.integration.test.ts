import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { deadlineDigestChatMessage } from "../lib/taskGoogleChat";
import { mutateTaskWithReview } from "../lib/workload/taskReview";
import { showTaskOnBoard } from "../lib/workload/taskSteps";
import { addSubtask, getTaskSteps } from "../lib/workload/taskStepsService";
import { addDays, todayVN } from "../lib/workload/timelineDates";
import { getProjectTimeline } from "../lib/workload/timelineService";
import { withReviewTransaction } from "./helpers/workloadReviewFixture";

test("step status and identifiers agree across timeline, modal and board filters", () => withReviewTransaction(async (tx, ids) => {
  const actor = { id: ids.admin };
  process.env.WORKLOAD_PLANNING_ENABLED = "false";
  const created = await addSubtask(tx, actor, { parentTaskId: ids.task, title: "Scheduled step" });
  assert.ok(created.ok);
  const id = created.data.taskId;
  const cancelledId = randomUUID();
  await tx.task.create({ data: { id: cancelledId, projectId: ids.project, creatorId: ids.admin, parentTaskId: ids.task,
    title: "Cancelled", status: "CANCELLED",
  } });
  const cancelled = await tx.task.findUniqueOrThrow({ where: { id: cancelledId } });
  assert.equal(cancelled.parentTaskId, ids.task);
  for (const status of ["IN_PROGRESS", "DONE"]) {
    const current = await tx.task.findUniqueOrThrow({ where: { id } });
    const result = await mutateTaskWithReview(tx, actor, { taskId: id, expectedUpdatedAt: current.updatedAt.toISOString(), status, data: {} });
    assert.ok(result.ok, JSON.stringify(result));
  }
  const on = todayVN();
  const timeline = await getProjectTimeline(tx, actor, { projectId: ids.project, from: on, to: addDays(on, 7) });
  assert.ok(timeline.ok);
  const child = timeline.data.taskSteps.find((step) => step.taskId === id);
  assert.equal(child?.parentTaskId, ids.task);
  assert.equal(showTaskOnBoard(child, false), false);
  assert.equal(showTaskOnBoard(child, true), true);
  assert.equal(showTaskOnBoard(undefined, false), true);
  assert.deepEqual(timeline.data.taskSteps.find((step) => step.taskId === ids.task),
    { taskId: ids.task, parentTaskId: null, stepDone: 1, stepTotal: 1 });
  const modal = await getTaskSteps(tx, actor, ids.task);
  assert.ok(modal.ok);
  assert.equal(modal.data.subtasks.find((task) => task.taskId === id)?.status, "DONE");
  assert.equal((await tx.task.findUniqueOrThrow({ where: { id: ids.task } })).status, "DONE");
  process.env.WORKLOAD_ENABLED = "false";
  process.env.WORKLOAD_PLANNING_ENABLED = "false";
  const active = await tx.task.findUniqueOrThrow({ where: { id } });
  assert.ok((await mutateTaskWithReview(tx, actor, {
    taskId: id, expectedUpdatedAt: active.updatedAt.toISOString(), status: "IN_PROGRESS", data: {},
  })).ok);
}));

test("deadline digest maps one line and link per task's own due date", () => {
  const dueDate = new Date("2026-12-01T10:00:00Z");
  const message = deadlineDigestChatMessage({
    baseUrl: "https://test.invalid", projectId: "project", projectName: "Project", overdue: [],
    dueToday: [
      { id: "parent", title: "Parent due", assigneeName: null, dueDate },
      { id: "child", title: "Step due", assigneeName: null, dueDate },
    ],
  });
  assert.ok(message);
  const serialized = JSON.stringify(message.cardsV2);
  assert.equal(serialized.match(/Parent due/g)?.length, 1);
  assert.equal(serialized.match(/Step due/g)?.length, 1);
  assert.match(serialized, /task=child/);
  assert.match(serialized, /task=parent/);
});
