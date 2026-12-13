import { Prisma, type Task } from "@prisma/client";
import type { ActionResult, PlanPatch, TaskPlanDTO } from "./stageAContract";
import { isISODate } from "./timelineDates";
import { recordNativeTaskPlanRevisionTx } from "./revisionBootstrap";

export function validatePlanRange(start: string | null, end: string | null): boolean {
  if (start === null || end === null) return start === null && end === null;
  return isISODate(start) && isISODate(end) && start <= end;
}

type TaskPlanRow = Pick<Task,
  "id" | "plannedStartOn" | "plannedEndOn" | "dueDate" | "planningVersion" | "timelineGroupId" | "updatedAt"
> & { executionParty?: Task["executionParty"] };

export function toTaskPlanDTO(task: TaskPlanRow, canEditPlan: boolean): TaskPlanDTO {
  return {
    taskId: task.id,
    ...(task.executionParty && task.executionParty !== "COMPANY" ? { executionParty: task.executionParty } : {}),
    plannedStartOn: task.plannedStartOn?.toISOString().slice(0, 10) ?? null,
    plannedEndOn: task.plannedEndOn?.toISOString().slice(0, 10) ?? null,
    dueDate: task.dueDate?.toISOString() ?? null,
    planningVersion: task.planningVersion,
    groupId: task.timelineGroupId,
    canEditPlan,
    taskUpdatedAt: task.updatedAt.toISOString(),
  };
}

/** Call from a transaction after source authorization. The caller owns the audit entry. */
export async function saveTaskPlanCoreTx(
  tx: Prisma.TransactionClient,
  patch: PlanPatch,
): Promise<ActionResult<Task>> {
  const updatedAt = new Date(patch.expectedTaskUpdatedAt);
  if (
    !validatePlanRange(patch.plannedStartOn, patch.plannedEndOn) ||
    !Number.isSafeInteger(patch.expectedPlanningVersion) ||
    patch.expectedPlanningVersion < 0 ||
    patch.expectedPlanningVersion >= 2_147_483_647 ||
    !Number.isFinite(updatedAt.getTime()) ||
    updatedAt.toISOString() !== patch.expectedTaskUpdatedAt
  ) {
    return { ok: false, code: "INVALID", message: "Lịch hoặc phiên bản công việc không hợp lệ" };
  }

  const task = await tx.task.findUnique({ where: { id: patch.taskId }, select: { projectId: true } });
  if (!task?.projectId) {
    return { ok: false, code: "NOT_FOUND", message: "Không tìm thấy công việc trong dự án" };
  }

  const groupId = patch.groupId;
  if (groupId !== undefined && groupId !== null) {
    const groups = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT id FROM "TaskTimelineGroup"
      WHERE id = ${groupId} AND "projectId" = ${task.projectId}
      FOR SHARE
    `);
    if (groups.length === 0) {
      return { ok: false, code: "INVALID", message: "Nhóm không thuộc dự án của công việc" };
    }
  }

  const changed = await tx.task.updateMany({
    where: { id: patch.taskId, projectId: task.projectId, planningVersion: patch.expectedPlanningVersion, updatedAt },
    data: {
      plannedStartOn: patch.plannedStartOn === null ? null : new Date(patch.plannedStartOn),
      plannedEndOn: patch.plannedEndOn === null ? null : new Date(patch.plannedEndOn),
      planningVersion: { increment: 1 },
      ...(groupId !== undefined ? { timelineGroupId: groupId } : {}),
    },
  });
  if (changed.count !== 1) {
    return { ok: false, code: "STALE", message: "Công việc đã thay đổi. Hãy tải lại trước khi lưu lịch" };
  }
  const saved = await tx.task.findUniqueOrThrow({ where: { id: patch.taskId } });
  await recordNativeTaskPlanRevisionTx(tx, saved);
  return { ok: true, data: saved };
}
