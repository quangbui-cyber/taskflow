import type { PrismaClient } from "@prisma/client";
import type { notify } from "../notify";
import { isOverdue } from "../dates";
import { ARCHIVED_PROJECT_STATUS_KEYS, isClosedTaskStatus, OPEN_TASK_STATUS_FILTER } from "../types";
import { isoToDateVN, todayVN } from "./timelineDates";

type StepParent = { id: string; status: string; assigneeId: string | null };
type StepNoticeSender = typeof notify;
type TaskReader = Pick<PrismaClient, "task">;

export function stepAssignedRecipient(assigneeId: string | null, actorId: string) {
  return assigneeId === actorId ? null : assigneeId;
}

export function stepsDoneRecipient(parent: StepParent, steps: readonly { status: string }[], on: string) {
  const live = steps.filter(({ status }) => status !== "CANCELLED");
  return parent.assigneeId && !isClosedTaskStatus(parent.status) && live.length && live.every(({ status }) => status === "DONE")
    ? { userId: parent.assigneeId, dedupeKey: "steps-done:" + parent.id + ":" + on }
    : null;
}

export function stepLateRecipient(parent: StepParent, step: StepParent & { dueDate: Date | null }) {
  if (!parent.assigneeId || parent.assigneeId === step.assigneeId || !step.dueDate ||
      isClosedTaskStatus(parent.status) || isClosedTaskStatus(step.status)) return null;
  return {
    userId: parent.assigneeId,
    dedupeKey: ["step-late", step.id, isoToDateVN(step.dueDate.toISOString()), parent.assigneeId].join(":"),
  };
}

export async function notifyStepAssignees(db: TaskReader, ids: readonly string[], actorId: string, send: StepNoticeSender) {
  const steps = await db.task.findMany({
    where: { id: { in: [...ids] }, parentTaskId: { not: null }, assigneeId: { not: actorId } },
    select: { id: true, title: true, assigneeId: true, projectId: true, parentTask: { select: { id: true, title: true, projectId: true } } },
  });
  for (const step of steps) {
    const userId = stepAssignedRecipient(step.assigneeId, actorId);
    if (!userId || !step.projectId || step.parentTask?.projectId !== step.projectId) continue;
    await send([userId], {
      type: "TASK_ASSIGNED", taskId: step.id, projectId: step.projectId,
      message: "Bạn được giao bước “" + step.title + "” của việc “" + step.parentTask.title + "”",
    });
  }
}

export async function notifyParentIfStepsDone(db: TaskReader, stepIds: readonly string[], send: StepNoticeSender) {
  const parents = await db.task.findMany({
    where: {
      subtasks: { some: { id: { in: [...stepIds] }, status: "DONE" } },
      status: OPEN_TASK_STATUS_FILTER, projectId: { not: null }, assigneeId: { not: null },
    },
    select: { id: true, title: true, status: true, assigneeId: true, projectId: true, subtasks: { select: { status: true } } },
  });
  for (const parent of parents) {
    const recipient = stepsDoneRecipient(parent, parent.subtasks, todayVN());
    if (!recipient || !parent.projectId) continue;
    await send([recipient.userId], {
      type: "TASK_UPDATED", taskId: parent.id, projectId: parent.projectId, dedupeKey: () => recipient.dedupeKey,
      message: "Mọi bước của “" + parent.title + "” đã xong. Đóng việc cha?",
    });
  }
}

export async function notifyOverdueStepParents(db: TaskReader, send: StepNoticeSender) {
  const steps = await db.task.findMany({
    where: {
      parentTask: { is: { status: OPEN_TASK_STATUS_FILTER, assigneeId: { not: null } } },
      status: OPEN_TASK_STATUS_FILTER, dueDate: { lte: new Date() },
      project: { is: { status: { notIn: [...ARCHIVED_PROJECT_STATUS_KEYS] } } },
    },
    select: {
      id: true, title: true, status: true, dueDate: true, assigneeId: true, projectId: true,
      parentTask: { select: { id: true, title: true, status: true, assigneeId: true, projectId: true } },
    },
  });
  for (const step of steps) {
    const parent = step.parentTask;
    if (!step.projectId || !parent || parent.projectId !== step.projectId || !step.dueDate || !isOverdue(step.dueDate)) continue;
    const recipient = stepLateRecipient(parent, step);
    if (!recipient) continue;
    await send([recipient.userId], {
      type: "DEADLINE_REMINDER", taskId: parent.id, projectId: step.projectId, dedupeKey: () => recipient.dedupeKey,
      message: "Bước “" + step.title + "” của việc “" + parent.title + "” đã trễ hạn",
    });
  }
}
