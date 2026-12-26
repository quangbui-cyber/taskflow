import type {
  DependencyDTO,
  ISODate,
  MilestoneConstraintDTO,
  MilestoneDTO,
  TaskPlanDTO,
  TimelineConflictDTO,
  WorkCalendarDTO,
} from "./stageAContract";
import { addDays, formatDayMonth, isoToDateVN, isWorkingDay } from "./timelineDates";

/**
 * Bộ đánh giá xung đột thuần dùng cho mock và preview phía client.
 * Backend có service riêng (wl-05/wl-06); kết quả server luôn là nguồn chính.
 */

const MAX_STEPS = 3660;

function rollForward(calendar: WorkCalendarDTO, date: ISODate): ISODate {
  let current = date;
  for (let i = 0; i < MAX_STEPS && !isWorkingDay(calendar, current); i++) current = addDays(current, 1);
  return current;
}

/** Dời `date` thêm `n` ngày làm việc (n âm là lùi), bắt đầu từ ngày làm việc gần nhất. */
export function shiftWorkingDays(calendar: WorkCalendarDTO, date: ISODate, n: number): ISODate {
  let current = rollForward(calendar, date);
  const step = n >= 0 ? 1 : -1;
  let remaining = Math.abs(n);
  let guard = 0;
  while (remaining > 0 && guard++ < MAX_STEPS) {
    current = addDays(current, step);
    if (isWorkingDay(calendar, current)) remaining--;
  }
  return current;
}

type Named = { id: string; title: string };

export function evaluateTimeline(input: {
  plans: TaskPlanDTO[];
  dependencies: DependencyDTO[];
  milestones: MilestoneDTO[];
  milestoneConstraints: MilestoneConstraintDTO[];
  calendar: WorkCalendarDTO | null;
  tasks: Named[];
}): TimelineConflictDTO[] {
  const { plans, dependencies, milestones, milestoneConstraints, calendar, tasks } = input;
  const planOf = new Map(plans.map((plan) => [plan.taskId, plan]));
  const titleOf = (id: string) => tasks.find((task) => task.id === id)?.title ?? "Task";
  const conflicts: TimelineConflictDTO[] = [];

  for (const plan of plans) {
    if (!plan.plannedEndOn || !plan.dueDate) continue;
    const due = isoToDateVN(plan.dueDate);
    if (plan.plannedEndOn > due) {
      conflicts.push({
        kind: "DEADLINE",
        taskId: plan.taskId,
        message: `${titleOf(plan.taskId)}: kế hoạch kết thúc ${formatDayMonth(plan.plannedEndOn)}, sau hạn ${formatDayMonth(due)}`,
      });
    }
  }

  if (dependencies.length > 0 && !calendar) {
    conflicts.push({ kind: "MISSING_CALENDAR", taskId: null, message: "Chưa có lịch làm việc nên chưa kiểm tra được phụ thuộc" });
  }

  if (calendar) {
    for (const dep of dependencies) {
      const a = planOf.get(dep.predecessorId);
      const b = planOf.get(dep.successorId);
      if (!a?.plannedStartOn || !a.plannedEndOn || !b?.plannedStartOn || !b.plannedEndOn) continue;
      const aFinishExclusive = addDays(a.plannedEndOn, 1);
      const bFinishExclusive = addDays(b.plannedEndOn, 1);
      let required: ISODate;
      let actual: ISODate;
      switch (dep.type) {
        case "FS":
          required = shiftWorkingDays(calendar, aFinishExclusive, dep.lagWorkingDays);
          actual = b.plannedStartOn;
          break;
        case "SS":
          required = shiftWorkingDays(calendar, a.plannedStartOn, dep.lagWorkingDays);
          actual = b.plannedStartOn;
          break;
        case "FF":
          required = shiftWorkingDays(calendar, aFinishExclusive, dep.lagWorkingDays);
          actual = bFinishExclusive;
          break;
        case "SF":
          required = shiftWorkingDays(calendar, a.plannedStartOn, dep.lagWorkingDays);
          actual = bFinishExclusive;
          break;
      }
      if (actual < required) {
        const isStart = dep.type === "FS" || dep.type === "SS";
        const shown = isStart ? required : addDays(required, -1);
        conflicts.push({
          kind: "DEPENDENCY",
          taskId: dep.successorId,
          dependencyId: dep.id,
          message: `${titleOf(dep.successorId)} cần ${isStart ? "bắt đầu" : "kết thúc"} từ ${formatDayMonth(shown)} theo ${titleOf(dep.predecessorId)}`,
        });
      }
    }
  }

  for (const constraint of milestoneConstraints) {
    const milestone = milestones.find((item) => item.id === constraint.milestoneId);
    const plan = planOf.get(constraint.taskId);
    if (!milestone?.isFixed || !plan?.plannedStartOn || !plan.plannedEndOn) continue;
    const value = constraint.boundary === "START" ? plan.plannedStartOn : plan.plannedEndOn;
    const ok = constraint.relation === "ON_OR_BEFORE" ? value <= milestone.onDate : value >= milestone.onDate;
    if (!ok) {
      conflicts.push({
        kind: "FIXED_MILESTONE",
        taskId: constraint.taskId,
        milestoneId: milestone.id,
        message: `${titleOf(constraint.taskId)} ${constraint.boundary === "START" ? "bắt đầu" : "kết thúc"} ${constraint.relation === "ON_OR_BEFORE" ? "sau" : "trước"} mốc cố định ${milestone.title} (${formatDayMonth(milestone.onDate)})`,
      });
    }
  }

  return conflicts;
}

/** Phát hiện vòng lặp khi thêm cạnh predecessor → successor. */
export function createsCycle(dependencies: Pick<DependencyDTO, "id" | "predecessorId" | "successorId">[], edge: { id?: string; predecessorId: string; successorId: string }): boolean {
  if (edge.predecessorId === edge.successorId) return true;
  const next = new Map<string, string[]>();
  for (const dep of dependencies) {
    if (dep.id === edge.id) continue;
    next.set(dep.predecessorId, [...(next.get(dep.predecessorId) ?? []), dep.successorId]);
  }
  const stack = [edge.successorId];
  const seen = new Set<string>();
  while (stack.length) {
    const node = stack.pop()!;
    if (node === edge.predecessorId) return true;
    if (seen.has(node)) continue;
    seen.add(node);
    stack.push(...(next.get(node) ?? []));
  }
  return false;
}
