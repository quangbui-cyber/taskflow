import { parentDatesModeOf, rollupOfSteps } from "./stepHierarchy";
import { lockStepParentTx, nativeStepEffectiveOn, updateStepShellTx } from "./taskStepsService";
import type { TimelineActor } from "./timelineAccess";
import { Prisma, type Task } from "@prisma/client";
import type { ActionResult, PlanPatch, TaskPlanDTO } from "./stageAContract";
import { isISODate, todayVN } from "./timelineDates";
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
    parentDatesMode: null, rollupStartOn: null, rollupEndOn: null,
    taskUpdatedAt: task.updatedAt.toISOString(),
  };
}

type ParentDateSource = Pick<Task, "id" | "parentTaskId" | "parentDatesMode">;
type StepDateSource = Pick<Task, "status" | "plannedStartOn" | "plannedEndOn">;
const dateOnly = (date: Date | null) => date?.toISOString().slice(0, 10) ?? null;

export function withParentDates(plan: TaskPlanDTO, task: ParentDateSource, steps: readonly StepDateSource[]): TaskPlanDTO {
  if (task.parentTaskId || !steps.length) return plan;
  return {
    ...plan, parentDatesMode: parentDatesModeOf(task.parentDatesMode, true),
    ...rollupOfSteps(steps.map((step) => ({
      status: step.status, plannedStartOn: dateOnly(step.plannedStartOn), plannedEndOn: dateOnly(step.plannedEndOn),
    }))),
  };
}

export async function readTaskPlanWithParentDates(tx: Prisma.TransactionClient, task: Task, canEditPlan: boolean) {
  const steps = task.parentTaskId ? [] : await tx.task.findMany({
    where: { parentTaskId: task.id }, select: { status: true, plannedStartOn: true, plannedEndOn: true },
  });
  return withParentDates(toTaskPlanDTO(task, canEditPlan), task, steps);
}
/** Call from a transaction after source authorization. The caller owns the audit entry. */
export async function saveTaskPlanCoreTx(
  tx: Prisma.TransactionClient,
  patch: PlanPatch,
  actor?: TimelineActor,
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

  const initial = await tx.task.findUnique({ where: { id: patch.taskId }, select: { parentTaskId: true } });
  if (initial?.parentTaskId) {
    if (!actor) return { ok: false, code: "FORBIDDEN", message: "Cần người thực hiện khi đổi lịch bước" };
    await lockStepParentTx(tx, initial);
    await tx.$queryRaw`SELECT id FROM "Task" WHERE id = ${patch.taskId} FOR UPDATE`;
  }
  const task = await tx.task.findUnique({ where: { id: patch.taskId } });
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

  let effectiveOn: string | undefined;
  if (task.parentTaskId) {
    const today = todayVN();
    const previousStart = task.plannedStartOn?.toISOString().slice(0, 10) ?? null;
    const earlier = patch.plannedStartOn && (!previousStart || patch.plannedStartOn < previousStart);
    const result = await nativeStepEffectiveOn(tx, task, earlier ? patch.plannedStartOn : null, today);
    if (!result.ok) return { ok: false, code: result.code, message: "Kỳ Workload hiện tại đã khóa" };
    effectiveOn = result.effectiveOn;
  }

  const steps = task.parentTaskId ? [] : await tx.task.findMany({
    where: { parentTaskId: task.id }, select: { status: true, plannedStartOn: true, plannedEndOn: true },
  });
  const groupChanged = groupId !== undefined && groupId !== task.timelineGroupId;
  const shown = withParentDates(toTaskPlanDTO(task, true), task, steps);
  // Dialog gửi kèm ngày đang hiện khi chỉ đổi nhóm: việc cha đang theo các bước thì giữ nguyên lịch và chế độ.
  const onlyGroup = groupChanged && shown.parentDatesMode === "AUTO" &&
    patch.plannedStartOn === (shown.rollupStartOn ?? shown.plannedStartOn) &&
    patch.plannedEndOn === (shown.rollupEndOn ?? shown.plannedEndOn);
  const changed = await tx.task.updateMany({
    where: { id: patch.taskId, projectId: task.projectId, planningVersion: patch.expectedPlanningVersion, updatedAt },
    data: {
      ...(onlyGroup ? {} : {
        plannedStartOn: patch.plannedStartOn === null ? null : new Date(patch.plannedStartOn),
        plannedEndOn: patch.plannedEndOn === null ? null : new Date(patch.plannedEndOn),
        ...(steps.length ? { parentDatesMode: "MANUAL" } : {}),
      }),
      planningVersion: { increment: 1 },
      ...(groupId !== undefined ? { timelineGroupId: groupId } : {}),
    },
  });
  if (changed.count !== 1) {
    return { ok: false, code: "STALE", message: "Công việc đã thay đổi. Hãy tải lại trước khi lưu lịch" };
  }
  if (groupChanged && steps.length) {
    await tx.task.updateMany({
      where: { parentTaskId: task.id }, data: { timelineGroupId: groupId, planningVersion: { increment: 1 } },
    });
  }
  const saved = await tx.task.findUniqueOrThrow({ where: { id: patch.taskId } });
  await recordNativeTaskPlanRevisionTx(tx, saved, effectiveOn);
  if (actor && effectiveOn) await updateStepShellTx(tx, actor, task, saved, effectiveOn);
  return { ok: true, data: saved };
}
