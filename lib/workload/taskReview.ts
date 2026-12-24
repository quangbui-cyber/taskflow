import { createHash, randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { workloadPlanningEnabled } from "../features";
import { assertOwnerAccess, assertTaskAccess, isValidAssignee } from "../taskAccess";
import { isTaskReviewStatus, STATUSES, type TaskReviewStatus } from "../types";
import { requireWorkloadPlanningReady } from "./revisionBootstrap";
import { inWorkloadTransaction, type WorkloadWriteDb } from "./programMutation";
import { validTaskTimeRange } from "../taskTimeRange";
import { executionPartyProposalRequired, externalTaskAssigneeRequired, hasExternalTaskAssigneeIssue, isExternalExecutionParty, normalizeTaskExecutionParty } from "./taskExecutionParty";
import { workloadId } from "./validation";
import { resolveTaskReviewTransition } from "./taskReviewRules";

export { resolveTaskReviewTransition } from "./taskReviewRules";

export async function taskReviewEntryEnabled(db: Prisma.TransactionClient) {
  return workloadPlanningEnabled() && (await requireWorkloadPlanningReady(db)).ok;
}

type TaskProgressFields = {
  title?: string; description?: string | null; result?: string | null; priority?: string;
  startDate?: Date | null; dueDate?: Date | null; assigneeId?: string | null; order?: number;
};
type TaskProgressCommand = {
  taskId: string; status?: string; expectedUpdatedAt: string; reviewApproverName?: string | null; data: TaskProgressFields;
  executionParty?: string; externalPartyName?: string | null;
};
const stale = { ok: false, error: "Công việc đã thay đổi. Hãy tải lại." } as const;
const denied = { ok: false, error: "Bạn không có quyền chuyển công việc sang trạng thái này." } as const;
const invalid = { ok: false, error: "Thông tin duyệt công việc không hợp lệ." } as const;

export function mutateTaskWithReview(db: WorkloadWriteDb, session: { id: string }, input: TaskProgressCommand) {
  const expected = new Date(input.expectedUpdatedAt);
  if (!workloadId(input.taskId) || !Number.isFinite(expected.getTime()) || expected.toISOString() !== input.expectedUpdatedAt) {
    return Promise.resolve(invalid);
  }
  return inWorkloadTransaction(db, async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Task" WHERE id = ${input.taskId} FOR UPDATE`;
    const actor = await tx.user.findUnique({ where: { id: session.id, isActive: true, deletedAt: null },
      select: { id: true, role: true } });
    if (!actor) return denied;
    const source = await assertTaskAccess(tx, actor, input.taskId, "EDIT");
    if (!("task" in source)) return { ok: false as const, error: source.error };
    const { task } = source;
    const status = input.status ?? task.status;
    if (input.status !== undefined && !isTaskReviewStatus(status) && !STATUSES.some(({ key }) => key === status)) return invalid;
    if (input.executionParty !== undefined || input.externalPartyName !== undefined) {
      const requested = normalizeTaskExecutionParty(input.executionParty ?? task.executionParty,
        input.externalPartyName === undefined ? task.externalPartyName : input.externalPartyName);
      if (!requested || requested.executionParty !== task.executionParty || requested.externalPartyName !== task.externalPartyName) {
        return { ok: false as const, error: executionPartyProposalRequired };
      }
    }
    const newAssignee = input.data.assigneeId;
    if (newAssignee !== undefined && newAssignee !== task.assigneeId &&
      await hasExternalTaskAssigneeIssue(tx, task.owner, task.executionParty, newAssignee)) {
      return { ok: false as const, error: externalTaskAssigneeRequired };
    }
    if (newAssignee !== undefined && newAssignee !== task.assigneeId) {
      if (task.owner.kind !== "PROJECT") {
        const assignment = await assertOwnerAccess(tx, actor, task.owner, "CREATE_TASK");
        if ("error" in assignment) return { ok: false as const, error: assignment.error };
      }
      if (newAssignee !== null && !await isValidAssignee(tx, task.owner, newAssignee)) return denied;
    }
    if (!validTaskTimeRange(input.data.startDate !== undefined ? input.data.startDate : task.startDate,
      input.data.dueDate !== undefined ? input.data.dueDate : task.dueDate)) return invalid;
    const key = "task-review:" + createHash("sha256").update(JSON.stringify([actor.id, input])).digest("hex");
    if (task.updatedAt.getTime() !== expected.getTime()) {
      const prior = await tx.taskReviewTransition.findUnique({ where: { idempotencyKey: key } });
      return prior?.taskId === task.id && prior.actorId === actor.id && prior.toStatus === status &&
        prior.taskUpdatedAt.getTime() === task.updatedAt.getTime()
        ? { ok: true as const, previous: task, current: task, replay: true, completedStepId: null } : stale;
    }
    const ready = status === "WAITING_APPROVAL" && task.status === "IN_PROGRESS" &&
      await taskReviewEntryEnabled(tx);
    const transition = resolveTaskReviewTransition(task, { actorId: actor.id, nextStatus: status, enabled: ready,
      approverName: input.reviewApproverName });
    if (transition.kind === "DENY") return denied;
    if (transition.kind === "INVALID") return invalid;
    const now = new Date(Math.max(Date.now(), task.updatedAt.getTime() + 1));
    const review = transition.kind === "SUBMIT"
      ? { reviewCycleId: randomUUID(), reviewStartedAt: now, reviewApproverName: transition.approverName }
      : { reviewCycleId: task.reviewCycleId, reviewStartedAt: task.reviewStartedAt, reviewApproverName: task.reviewApproverName };
    const changed = transition.kind === "SUBMIT" || transition.kind === "REVIEW";
    if (changed && (!review.reviewCycleId || !review.reviewStartedAt)) return invalid;
    const completedAt = status === "DONE" ? (task.status === "DONE" ? task.completedAt : now) : null;
    const data: Prisma.TaskUncheckedUpdateInput = {
      ...input.data,
      updatedAt: now,
      ...(transition.kind === "SUBMIT" ? review : {}),
      ...(input.status === undefined ? {} : { status, completedAt }),
    };
    const updated = await tx.task.update({ where: { id: task.id, status: task.status, updatedAt: expected }, data,
      include: { assignee: { select: { name: true } } } });
    if (changed && review.reviewCycleId && review.reviewStartedAt) {
      await tx.taskReviewTransition.create({ data: {
        taskId: task.id, liveTaskId: task.id, actorId: actor.id,
        reviewCycleId: review.reviewCycleId, reviewStartedAt: review.reviewStartedAt, reviewApproverName: review.reviewApproverName,
        fromStatus: task.status, toStatus: status, recordedAt: now, taskUpdatedAt: updated.updatedAt, idempotencyKey: key,
      } });
    }
    if (isExternalExecutionParty(task.executionParty) && updated.assigneeId !== task.assigneeId) {
      await tx.workloadAudit.create({ data: {
        actorId: actor.id, entityType: "TASK", entityId: task.id, kind: "EXTERNAL_TASK_ASSIGNEE_CHANGED",
        idempotencyKey: key, before: { assigneeId: task.assigneeId, executionParty: task.executionParty },
        after: { assigneeId: updated.assigneeId, executionParty: updated.executionParty, changedAt: now.toISOString() },
      } });
    }
    const completedStepId = updated.parentTaskId && status === "DONE" && task.status !== "DONE" ? task.id : null;
    return { ok: true as const, previous: task, current: updated, replay: false, completedStepId };
  });
}

export type { TaskReviewStatus };
