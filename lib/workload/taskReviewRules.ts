import { isTaskReviewStatus, STATUSES, TASK_CANCELLED, TASK_REVIEW_STATUSES, type TaskDTO } from "../types";

type ReviewAccess = { status: string; assigneeId: string | null; creatorId: string };
type ReviewCommand = { actorId: string; enabled: boolean; nextStatus: string; approverName?: string | null };

export function resolveTaskReviewTransition(task: ReviewAccess, input: ReviewCommand) {
  const { actorId, nextStatus, enabled } = input;
  if (task.status === TASK_CANCELLED || nextStatus === TASK_CANCELLED) return { kind: "DENY" } as const;
  if (task.status === nextStatus || (!isTaskReviewStatus(task.status) && !isTaskReviewStatus(nextStatus))) {
    return input.approverName === undefined ? { kind: "LEGACY" } as const : { kind: "INVALID" } as const;
  }
  if (nextStatus === "WAITING_APPROVAL" && (task.status === "IN_PROGRESS" || task.status === "CHANGES_REQUESTED")) {
    if (task.assigneeId !== actorId || (!enabled && task.status === "IN_PROGRESS")) return { kind: "DENY" } as const;
    if (input.approverName != null && (typeof input.approverName !== "string" || input.approverName.trim().length > 160)) {
      return { kind: "INVALID" } as const;
    }
    return { kind: "SUBMIT", approverName: input.approverName?.trim() || null } as const;
  }
  if (task.status === "WAITING_APPROVAL" && (nextStatus === "DONE" || nextStatus === "CHANGES_REQUESTED")) {
    const canComplete = nextStatus === "DONE" && actorId === task.assigneeId;
    if (actorId !== task.creatorId && !canComplete) return { kind: "DENY" } as const;
    return input.approverName === undefined ? { kind: "REVIEW" } as const : { kind: "INVALID" } as const;
  }
  return { kind: "DENY" } as const;
}

export function taskLaneStatuses(showReview: boolean) {
  return showReview ? [STATUSES[0], STATUSES[1], ...TASK_REVIEW_STATUSES, STATUSES[2]] : STATUSES;
}

export function taskStatusChoices(task: Pick<TaskDTO, "status" | "assigneeId" | "creator">, userId: string, enabled: boolean) {
  const original = { status: task.status, assigneeId: task.assigneeId, creatorId: task.creator.id };
  const choose = taskLaneStatuses(enabled || isTaskReviewStatus(task.status)).filter(({ key }) =>
    key === task.status || resolveTaskReviewTransition(original, { actorId: userId, enabled, nextStatus: key }).kind !== "DENY");
  return choose.length ? choose : [{ key: task.status, label: task.status === TASK_CANCELLED ? "Đã đóng" : task.status }];
}
