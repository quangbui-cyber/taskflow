import type { ISODate, WorkCalendarDTO } from "./stageAContract";
import { templateDate } from "./timelineDates";

export function stepAnchorDate(plannedEndOn: ISODate | null, dueDate: ISODate | null) {
  return plannedEndOn ?? dueDate;
}

export function stepDueDate(anchor: ISODate | null, dueOffset: number | null, calendar: WorkCalendarDTO | null) {
  return anchor === null || dueOffset === null ? null : templateDate(anchor, dueOffset, calendar).date;
}

export function canAddSubtask(task: { parentTaskId: string | null; opportunityId: string | null; clientId: string | null }) {
  return task.parentTaskId === null && task.opportunityId === null && task.clientId === null;
}

export function summarizeSteps(taskId: string, steps: readonly { status: string }[]) {
  const active = steps.filter(({ status }) => status !== "CANCELLED");
  return { taskId, done: active.filter(({ status }) => status === "DONE").length, total: active.length };
}

export function nextSortOrder(steps: readonly { sortOrder: number }[]) {
  return steps.reduce((max, { sortOrder }) => Math.max(max, sortOrder), -1) + 1;
}

export type StepEffectiveOnFloors = {
  previousRevisionValidFrom: ISODate | null;
  firstUnlockedDay: ISODate | null;
  lastStepEventOn: ISODate | null;
};

export function stepEffectiveOn(today: ISODate, plannedStartOn: ISODate, floors: StepEffectiveOnFloors):
  { ok: true; effectiveOn: ISODate } | { ok: false; code: "PERIOD_LOCKED" } {
  if (floors.firstUnlockedDay !== null && floors.firstUnlockedDay > today) {
    return { ok: false, code: "PERIOD_LOCKED" };
  }
  let effectiveOn = plannedStartOn < today ? plannedStartOn : today;
  for (const floor of Object.values(floors)) {
    if (floor !== null && floor > effectiveOn) effectiveOn = floor;
  }
  return { ok: true, effectiveOn };
}

export function shellFromAfterAdd(existingShellFrom: ISODate | null, effectiveOn: ISODate) {
  return existingShellFrom !== null && existingShellFrom < effectiveOn ? existingShellFrom : effectiveOn;
}

export function shellFromAfterRemove(
  currentShellFrom: ISODate | null,
  remainingSteps: readonly { status: string; plannedStartOn: ISODate | null; plannedEndOn: ISODate | null }[],
) {
  return remainingSteps.some((step) => step.status !== "CANCELLED" && step.plannedStartOn && step.plannedEndOn)
    ? currentShellFrom : null;
}

export function showTaskOnBoard(step: { parentTaskId: string | null } | undefined, showSteps: boolean) {
  return showSteps || !step?.parentTaskId;
}

export function isShellOn(task: { shellFrom: ISODate | null }, date: ISODate) {
  return task.shellFrom !== null && task.shellFrom <= date;
}
