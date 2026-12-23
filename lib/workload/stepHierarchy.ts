import { isClosedTaskStatus } from "../types";
import type {
  ISODate, MilestoneConstraintDTO, MilestoneDTO, ParentDatesMode, StepShiftConflictDTO, StepShiftDTO,
} from "./stageAContract";
import { addDays, diffDays, formatDayMonth, isISODate, isoToDateVN } from "./timelineDates";

type PlanRange = { plannedStartOn: ISODate | null; plannedEndOn: ISODate | null };
type Rollup = { rollupStartOn: ISODate | null; rollupEndOn: ISODate | null };
const dayMs = 86_400_000;

export function rollupOfSteps(steps: readonly (PlanRange & { status: string })[]): Rollup {
  let rollupStartOn: ISODate | null = null;
  let rollupEndOn: ISODate | null = null;
  for (const step of steps) {
    const { plannedStartOn: start, plannedEndOn: end } = step;
    if (step.status === "CANCELLED" || !start || !end) continue;
    if (!rollupStartOn || start < rollupStartOn) rollupStartOn = start;
    if (!rollupEndOn || end > rollupEndOn) rollupEndOn = end;
  }
  return { rollupStartOn, rollupEndOn };
}

export function parentDatesModeOf(stored: ParentDatesMode | null, hasSteps: boolean): ParentDatesMode | null {
  return hasSteps ? stored ?? "AUTO" : null;
}

export function isOutsideParentRange(parent: PlanRange, step: PlanRange) {
  if (!step.plannedStartOn || !step.plannedEndOn) return false;
  return !parent.plannedStartOn || !parent.plannedEndOn ||
    step.plannedStartOn < parent.plannedStartOn || step.plannedEndOn > parent.plannedEndOn;
}

export function extendParentRange(parent: PlanRange, step: PlanRange): PlanRange {
  if (!step.plannedStartOn || !step.plannedEndOn) return parent;
  return {
    plannedStartOn: !parent.plannedStartOn || step.plannedStartOn < parent.plannedStartOn
      ? step.plannedStartOn : parent.plannedStartOn,
    plannedEndOn: !parent.plannedEndOn || step.plannedEndOn > parent.plannedEndOn
      ? step.plannedEndOn : parent.plannedEndOn,
  };
}

const isoTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

export function resolveShiftDue(oldDue: Date | null, newDueInput: string) {
  if (!oldDue || !Number.isFinite(oldDue.getTime())) return null;
  const oldOn = isoToDateVN(oldDue.toISOString());
  let dueDate: Date;
  if (isoTimestamp.test(newDueInput)) {
    if (!isISODate(newDueInput.slice(0, 10))) return null;
    dueDate = new Date(newDueInput);
  } else {
    if (!isISODate(newDueInput)) return null;
    dueDate = new Date(oldDue.getTime() + diffDays(oldOn, newDueInput) * dayMs);
  }
  if (!Number.isFinite(dueDate.getTime())) return null;
  return { dueDate, deltaDays: diffDays(oldOn, isoToDateVN(dueDate.toISOString())) };
}

export function shiftStepMove(
  step: PlanRange & { taskId: string; title: string; status: string; assigneeId: string | null; dueDate: string | null },
  deltaDays: number,
): Omit<StepShiftDTO, "conflicts"> | null {
  if (isClosedTaskStatus(step.status) || (!step.plannedStartOn && !step.dueDate)) return null;
  const { taskId, title, assigneeId, plannedStartOn, plannedEndOn, dueDate } = step;
  return {
    taskId, title, assigneeId, from: { plannedStartOn, plannedEndOn, dueDate },
    to: {
      plannedStartOn: plannedStartOn ? addDays(plannedStartOn, deltaDays) : null,
      plannedEndOn: plannedEndOn ? addDays(plannedEndOn, deltaDays) : null,
      dueDate: dueDate ? new Date(new Date(dueDate).getTime() + deltaDays * dayMs).toISOString() : null,
    },
  };
}

export function shiftConflicts(
  move: Omit<StepShiftDTO, "conflicts">,
  input: { firstUnlockedDay: ISODate | null; fixedMilestones: readonly Pick<MilestoneDTO, "id" | "title" | "onDate">[];
    constraints: readonly Pick<MilestoneConstraintDTO, "taskId" | "milestoneId" | "boundary" | "relation">[] },
): (StepShiftConflictDTO & { blocking: boolean })[] {
  const { firstUnlockedDay, fixedMilestones, constraints } = input;
  const { from, to } = move;
  const notes: (StepShiftConflictDTO & { blocking: boolean })[] = [];
  if (firstUnlockedDay && [from.plannedStartOn, to.plannedStartOn].some((day) => day && day < firstUnlockedDay)) {
    notes.push({ kind: "LOCKED_PERIOD", blocking: false, message: `Chạm kỳ đã khoá (đến ${formatDayMonth(addDays(firstUnlockedDay, -1))})` });
  }
  const endFrom = from.plannedEndOn ?? (from.dueDate ? isoToDateVN(from.dueDate) : null);
  const endTo = to.plannedEndOn ?? (to.dueDate ? isoToDateVN(to.dueDate) : null);
  for (const milestone of fixedMilestones) {
    const label = `${milestone.title} (${formatDayMonth(milestone.onDate)})`;
    const related = constraints.filter((row) => row.taskId === move.taskId && row.milestoneId === milestone.id);
    const violates = related.some(({ boundary, relation }) => {
      const day = boundary === "START" ? to.plannedStartOn : endTo;
      return day !== null && (relation === "ON_OR_BEFORE" ? day > milestone.onDate : day < milestone.onDate);
    });
    if (violates) {
      notes.push({ kind: "FIXED_MILESTONE", milestoneId: milestone.id, blocking: true, message: `Vướng mốc cố định ${label}` });
    } else if (!related.length && endFrom && endTo && (endFrom <= milestone.onDate) !== (endTo <= milestone.onDate)) {
      notes.push({ kind: "FIXED_MILESTONE", milestoneId: milestone.id, blocking: false, message: `Vượt mốc cố định ${label}` });
    }
  }
  return notes;
}

export function structureBlockers(
  dependencies: readonly { predecessorId: string; successorId: string }[],
  constraints: readonly { milestoneId: string }[],
  titleOf: (id: string) => string | undefined,
  milestoneTitleOf: (id: string) => string | undefined,
) {
  return [...new Set([
    ...dependencies.map(({ predecessorId, successorId }) =>
      `Phụ thuộc ${titleOf(predecessorId) ?? "Việc khác"} → ${titleOf(successorId) ?? "Việc khác"}`),
    ...constraints.map(({ milestoneId }) => `Mốc ${milestoneTitleOf(milestoneId) ?? "đã xoá"}`),
  ])];
}

export function checkStepOrder(currentIds: readonly string[], orderedIds: readonly string[]) {
  const actual = new Set(orderedIds);
  return actual.size === orderedIds.length && currentIds.length === actual.size && currentIds.every((id) => actual.has(id))
    ? { ok: true as const }
    : { ok: false as const, code: "STALE" as const, message: "Danh sách bước đã đổi, tải lại" };
}

export const roleNameKey = (name: string) => name.trim().toLowerCase();

export function resolveTemplateStepRole(
  step: { roleId: string | null; roleLabel?: string | null }, roles: readonly { id: string; name: string }[],
) {
  const key = roleNameKey(step.roleLabel ?? "");
  const role = step.roleId ? roles.find(({ id }) => id === step.roleId) :
    key ? roles.find(({ name }) => roleNameKey(name) === key) : undefined;
  return { roleId: role?.id ?? step.roleId, roleLabel: role?.name ?? step.roleLabel?.trim() ?? null };
}

export function placeRole<T extends { id: string; sortOrder: number }>(roles: readonly T[], roleId: string, sortOrder?: number) {
  const ordered = [...roles].sort((a, b) => a.sortOrder - b.sortOrder);
  const previous = ordered.findIndex(({ id }) => id === roleId);
  if (previous < 0) return ordered;
  const [role] = ordered.splice(previous, 1);
  const at = sortOrder === undefined ? previous : Math.max(0, Math.min(ordered.length, Math.trunc(sortOrder) - 1));
  ordered.splice(at, 0, role);
  return ordered.map((item, index) => ({ ...item, sortOrder: index + 1 }));
}
