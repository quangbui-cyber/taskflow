import { isClosedTaskStatus } from "../types";
import type { ISODate, SchedulePersonDTO } from "./stageAContract";
import { eachDay, isoToDateVN } from "./timelineDates";

export type PortfolioTask = {
  id: string;
  status: string;
  assigneeId: string | null;
  plannedStartOn: Date | null;
  plannedEndOn: Date | null;
  dueDate: Date | null;
  isShellAt?: (day: ISODate) => boolean;
};

export function planDays(task: PortfolioTask): { start: ISODate; end: ISODate } | null {
  if (!task.plannedStartOn || !task.plannedEndOn) return null;
  const start = task.plannedStartOn.toISOString().slice(0, 10);
  const end = task.plannedEndOn.toISOString().slice(0, 10);
  return start <= end ? { start, end } : null;
}

export function summarizeOpenTasks(tasks: readonly PortfolioTask[], asOf: ISODate) {
  const open = tasks.filter((task) => !isClosedTaskStatus(task.status));
  let workItems = 0;
  let overdue = 0;
  let unplanned = 0;
  let unassigned = 0;
  let deadlineConflicts = 0;
  for (const task of open) {
    const plan = planDays(task);
    const due = task.dueDate ? isoToDateVN(task.dueDate.toISOString()) : null;
    if (due && due < asOf) overdue++;
    if (!task.isShellAt?.(asOf)) {
      workItems++;
      if (!plan) unplanned++;
    }
    if (!task.assigneeId) unassigned++;
    if (plan && due && plan.end > due) deadlineConflicts++;
  }
  return { open: workItems, overdue, unplanned, unassigned, deadlineConflicts };
}

type Assignee = { id: string; name: string; avatarUrl: string | null };
export type ScheduledTask = PortfolioTask & { assignee: Assignee | null };

export function countOpenTasksByPersonDay(tasks: readonly ScheduledTask[], from: ISODate, to: ISODate, asOf: ISODate = from): SchedulePersonDTO[] {
  const byPerson = new Map<string, {
    assignee: Assignee;
    dates: Map<ISODate, number>;
    unplanned: number;
  }>();
  const seen = new Set<string>();
  for (const task of tasks) {
    const assignee = task.assignee;
    if (!assignee || isClosedTaskStatus(task.status)) continue;
    const key = JSON.stringify([assignee.id, task.id]);
    if (seen.has(key)) continue;
    seen.add(key);
    const totals = byPerson.get(assignee.id) ?? { assignee, dates: new Map<ISODate, number>(), unplanned: 0 };
    const plan = planDays(task);
    if (plan) {
      const start = plan.start < from ? from : plan.start;
      const end = plan.end > to ? to : plan.end;
      for (const date of eachDay(start, end)) {
        if (!task.isShellAt?.(date)) totals.dates.set(date, (totals.dates.get(date) ?? 0) + 1);
      }
    } else if (!task.isShellAt?.(asOf)) {
      totals.unplanned++;
    }
    byPerson.set(assignee.id, totals);
  }
  return [...byPerson.values()]
    .filter(({ dates, unplanned }) => dates.size > 0 || unplanned > 0)
    .map(({ assignee, dates, unplanned }) => ({
      userId: assignee.id,
      name: assignee.name,
      avatarUrl: assignee.avatarUrl,
      counts: [...dates].sort(([a], [b]) => a.localeCompare(b)).map(([date, count]) => ({ date, count })),
      unplanned,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "vi") || a.userId.localeCompare(b.userId));
}
