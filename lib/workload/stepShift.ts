import type { Task } from "@prisma/client";
import { workloadPlanningEnabled } from "../features";
import { assertOwnerAccess, assertTaskAccess } from "../taskAccess";
import { validTaskTimeRange } from "../taskTimeRange";
import { MAX_TIMELINE_EDGES, MAX_TIMELINE_TASKS } from "./dependencies";
import { inWorkloadTransaction, type WorkloadWriteDb } from "./programMutation";
import { lockWorkloadSettingsTx } from "./settings";
import type { ActionResult, ShiftStepsInput, StepShiftPreviewDTO, TimelineConflictDTO } from "./stageAContract";
import { resolveShiftDue, shiftConflicts, shiftStepMove } from "./stepHierarchy";
import { readTaskPlanWithParentDates, saveTaskPlanCoreTx, validatePlanRange } from "./taskPlan";
import { canAddSubtask } from "./taskSteps";
import { currentTimelineActor, type TimelineActor, type TimelineTx } from "./timelineAccess";
import { addDays, endOfMonth, startOfMonth, todayVN } from "./timelineDates";
import { timelineAudit, timelineForbidden } from "./timelineService";

const invalid = (message: string) => ({ ok: false as const, code: "INVALID" as const, message });
const day = (date: Date | null) => date?.toISOString().slice(0, 10) ?? null;
const timestamp = (date: Date | null) => date?.toISOString() ?? null;
const shiftInstant = (date: Date | null, delta: number) => date ? new Date(date.getTime() + delta * 86_400_000) : null;
type ShiftPlan = { task: Task; start: string | null; end: string | null; dueDate: Date | null; startDate: Date | null; changesPlan: boolean };
type ComputedShift = {
  projectId: string;
  preview: StepShiftPreviewDTO;
  updates: ShiftPlan[];
  conflicts: TimelineConflictDTO[];
  currentPeriodLocked: boolean;
};
type AppliedShift = StepShiftPreviewDTO & { taskUpdatedAt: string; parentStartDate: string | null };

async function computeShift(
  tx: TimelineTx, actor: TimelineActor, input: ShiftStepsInput, lock: boolean,
): Promise<ActionResult<ComputedShift>> {
  if (lock) {
    await lockWorkloadSettingsTx(tx);
    await tx.$queryRaw`SELECT id FROM "Task" WHERE id = ${input.parentTaskId} FOR UPDATE`;
  }
  const user = await currentTimelineActor(tx, actor);
  if (!user) return timelineForbidden;
  const access = await assertTaskAccess(tx, user, input.parentTaskId, "EDIT");
  if (!("task" in access) || !access.task.projectId || !canAddSubtask(access.task)) return timelineForbidden;
  const parent = access.task;
  const projectId = access.task.projectId;
  if (!("ok" in await assertOwnerAccess(tx, user, { kind: "PROJECT", id: projectId }, "CREATE_TASK"))) return timelineForbidden;
  if (!parent.dueDate) return invalid("Việc cha chưa có hạn cam kết");
  const newDue = resolveShiftDue(parent.dueDate, input.newDueDate);
  if (!newDue) return invalid("Hạn cam kết không hợp lệ");
  if (lock) {
    await tx.$queryRaw`SELECT id FROM "Task" WHERE "parentTaskId" = ${parent.id} ORDER BY id LIMIT ${MAX_TIMELINE_TASKS + 1} FOR UPDATE`;
  }
  const children = await tx.task.findMany({
    where: { parentTaskId: parent.id, projectId }, orderBy: [{ order: "asc" }, { id: "asc" }], take: MAX_TIMELINE_TASKS + 1,
  });
  if (!children.length) return invalid("Việc chưa có bước");
  if (children.length > MAX_TIMELINE_TASKS) return invalid("Việc có quá nhiều bước để dời cùng lúc");
  const today = todayVN();
  const month = startOfMonth(today);
  const [period, milestones, constraints] = await Promise.all([
    tx.workloadPeriodLock.findFirst({ where: { month: { lte: new Date(month) } }, orderBy: { month: "desc" } }),
    tx.projectMilestone.findMany({
      where: { projectId, isFixed: true }, orderBy: [{ onDate: "asc" }, { id: "asc" }], take: MAX_TIMELINE_TASKS + 1,
    }),
    tx.milestoneTaskConstraint.findMany({
      where: { taskId: { in: [parent.id, ...children.map(({ id }) => id)] }, milestone: { projectId, isFixed: true } },
      take: MAX_TIMELINE_EDGES + 1,
    }),
  ]);
  if (milestones.length > MAX_TIMELINE_TASKS || constraints.length > MAX_TIMELINE_EDGES) return invalid("Lịch vượt phạm vi xử lý");
  const firstUnlockedDay = period ? addDays(endOfMonth(day(period.month)!), 1) : null;
  const fixedMilestones = milestones.map((milestone) => ({ ...milestone, onDate: day(milestone.onDate)! }));
  const { deltaDays } = newDue;
  const preview: StepShiftPreviewDTO = {
    parentTaskId: parent.id, fromDueDate: parent.dueDate.toISOString(), toDueDate: newDue.dueDate.toISOString(), deltaDays, moves: [],
  };
  const updates: ShiftPlan[] = [];
  const conflicts: TimelineConflictDTO[] = [];
  for (const child of children) {
    if (!deltaDays) break;
    const move = shiftStepMove({
      taskId: child.id, title: child.title, status: child.status, assigneeId: child.assigneeId,
      plannedStartOn: day(child.plannedStartOn), plannedEndOn: day(child.plannedEndOn), dueDate: timestamp(child.dueDate),
    }, deltaDays);
    if (!move) continue;
    const notes = shiftConflicts(move, { firstUnlockedDay, fixedMilestones, constraints });
    for (const note of notes.filter(({ blocking }) => blocking)) {
      conflicts.push({ kind: "FIXED_MILESTONE", taskId: child.id, milestoneId: note.milestoneId, message: note.message });
    }
    preview.moves.push({ ...move, conflicts: notes.map(({ kind, milestoneId, message }) => ({ kind, milestoneId, message })) });
    updates.push({
      task: child, start: move.to.plannedStartOn, end: move.to.plannedEndOn, changesPlan: Boolean(move.from.plannedStartOn),
      startDate: shiftInstant(child.startDate, deltaDays), dueDate: move.to.dueDate ? new Date(move.to.dueDate) : null,
    });
  }
  const moveParent = Boolean(deltaDays && parent.parentDatesMode === "MANUAL" && parent.plannedStartOn && parent.plannedEndOn);
  const parentStart = day(parent.plannedStartOn);
  const parentEnd = day(parent.plannedEndOn);
  const parentUpdate = {
    task: parent, changesPlan: moveParent,
    start: moveParent && parentStart ? addDays(parentStart, deltaDays) : parentStart,
    end: moveParent && parentEnd ? addDays(parentEnd, deltaDays) : parentEnd,
    dueDate: newDue.dueDate, startDate: shiftInstant(parent.startDate, deltaDays),
  };
  if (moveParent) {
    const notes = shiftConflicts({
      taskId: parent.id, title: parent.title, assigneeId: parent.assigneeId,
      from: { plannedStartOn: parentStart, plannedEndOn: parentEnd, dueDate: timestamp(parent.dueDate) },
      to: { plannedStartOn: parentUpdate.start, plannedEndOn: parentUpdate.end, dueDate: preview.toDueDate },
    }, { firstUnlockedDay, fixedMilestones, constraints });
    for (const note of notes.filter(({ blocking }) => blocking)) {
      conflicts.push({ kind: "FIXED_MILESTONE", taskId: parent.id, milestoneId: note.milestoneId, message: note.message });
    }
  }
  updates.push(parentUpdate);
  return { ok: true, data: { preview, projectId, updates, conflicts, currentPeriodLocked: day(period?.month ?? null) === month } };
}

const needsApproval = (updates: readonly ShiftPlan[]) => workloadPlanningEnabled() && updates.some((row) => row.changesPlan);

export function previewShiftSteps(db: WorkloadWriteDb, actor: TimelineActor, input: ShiftStepsInput): Promise<ActionResult<StepShiftPreviewDTO>> {
  return inWorkloadTransaction(db, async (tx) => {
    const result = await computeShift(tx, actor, input, false);
    if (!result.ok) return result;
    const { preview, updates } = result.data;
    return { ok: true, data: { ...preview, requiresApproval: needsApproval(updates) } };
  });
}

class ShiftRejected extends Error {
  constructor(readonly result: Extract<ActionResult<never>, { ok: false }>) {
    super(result.message);
  }
}

export async function shiftSteps(db: WorkloadWriteDb, actor: TimelineActor, input: ShiftStepsInput): Promise<ActionResult<AppliedShift>> {
  const apply = async (tx: TimelineTx): Promise<ActionResult<AppliedShift>> => {
    const computed = await computeShift(tx, actor, input, true);
    if (!computed.ok) return computed;
    const { projectId, preview, updates, conflicts, currentPeriodLocked } = computed.data;
    if (needsApproval(updates)) {
      return { ok: false, code: "PLAN_APPROVAL_REQUIRED", message: "Thay đổi lịch qua đề xuất kế hoạch." };
    }
    const changesPlan = updates.some((row) => row.changesPlan);
    if (changesPlan && currentPeriodLocked) return { ok: false, code: "PERIOD_LOCKED", message: "Kỳ Workload hiện tại đã khóa" };
    if (conflicts.length) return { ...invalid("Lịch vi phạm mốc cố định"), conflicts };
    if (updates.some(({ startDate, dueDate, changesPlan, start, end }) =>
      !validTaskTimeRange(startDate, dueDate) || (changesPlan && !validatePlanRange(start, end)))) {
      return invalid("Giờ hoặc lịch sau khi dời không hợp lệ");
    }
    for (const update of updates) {
      const { task, start, end, changesPlan, startDate, dueDate } = update;
      if (changesPlan) {
        // A child may update the parent's shell and timestamp inside this same transaction.
        const current = task.id === preview.parentTaskId ? await tx.task.findUniqueOrThrow({ where: { id: task.id } }) : task;
        const before = await readTaskPlanWithParentDates(tx, current, true);
        const saved = await saveTaskPlanCoreTx(tx, {
          taskId: task.id, expectedPlanningVersion: current.planningVersion, expectedTaskUpdatedAt: current.updatedAt.toISOString(),
          plannedStartOn: start, plannedEndOn: end,
        }, actor);
        if (!saved.ok) throw new ShiftRejected(saved);
        await timelineAudit(tx, actor, projectId, "PLAN_SAVED", before, {
          ...await readTaskPlanWithParentDates(tx, saved.data, true), reason: "SHIFT_STEPS",
        }, task.id);
      }
      if (timestamp(task.startDate) !== timestamp(startDate) || timestamp(task.dueDate) !== timestamp(dueDate)) {
        await tx.task.update({ where: { id: task.id }, data: { startDate, dueDate } });
      }
    }
    if (preview.fromDueDate !== preview.toDueDate) {
      await timelineAudit(tx, actor, projectId, "STEPS_SHIFTED", { dueDate: preview.fromDueDate }, {
        dueDate: preview.toDueDate, deltaDays: preview.deltaDays, stepIds: preview.moves.map(({ taskId }) => taskId),
      }, preview.parentTaskId);
    }
    const parent = await tx.task.findUniqueOrThrow({
      where: { id: preview.parentTaskId }, select: { updatedAt: true, startDate: true },
    });
    return { ok: true, data: { ...preview, taskUpdatedAt: parent.updatedAt.toISOString(), parentStartDate: timestamp(parent.startDate) } };
  };
  try {
    if ("$transaction" in db) return await db.$transaction(apply, { timeout: 30_000 });
    await db.$executeRaw`SAVEPOINT workload_step_shift`;
    try {
      const result = await apply(db);
      await db.$executeRaw`RELEASE SAVEPOINT workload_step_shift`;
      return result;
    } catch (error) {
      await db.$executeRaw`ROLLBACK TO SAVEPOINT workload_step_shift`;
      await db.$executeRaw`RELEASE SAVEPOINT workload_step_shift`;
      throw error;
    }
  } catch (error) {
    if (error instanceof ShiftRejected) return error.result;
    throw error;
  }
}
