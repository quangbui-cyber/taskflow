import { isClosedTaskStatus, TASK_CANCELLED, type TaskDTO } from "@/lib/types";
import type { ISODate, ProjectTimelineDTO, TaskPlanDTO, TimelineGroupDTO } from "@/lib/workload/stageAContract";
import { isoToDateVN } from "@/lib/workload/timelineDates";
import type { GanttLevel, GanttStatusFilter } from "./ganttPrefs";

export const UNASSIGNED_PIC = "__unassigned__";

type RowTask = Pick<TaskDTO, "id" | "order" | "assigneeId" | "status" | "dueDate" | "updatedAt">;

export type GanttRow<T extends RowTask = TaskDTO> =
  | { kind: "milestones"; key: string }
  | { kind: "group"; key: string; group: TimelineGroupDTO; depth: number; stt: string; span: [ISODate, ISODate] | null; taskCount: number; collapsed: boolean }
  | { kind: "section"; key: string; label: string; count: number; collapsed: boolean }
  | { kind: "task"; key: string; task: T; plan: TaskPlanDTO; depth: number; stt: string; sub?: boolean;
      hasChildren?: boolean; isShell?: boolean; childCount?: number; collapsed?: boolean; stepLate?: boolean }
  | { kind: "add"; key: string; groupId: string | null; depth: number }
  | { kind: "addStep"; key: string; parentId: string; depth: number };

export function baseGanttRange(plan: TaskPlanDTO) {
  if (plan.parentDatesMode === "AUTO" && plan.rollupStartOn && plan.rollupEndOn) {
    return { start: plan.rollupStartOn, end: plan.rollupEndOn };
  }
  if (!plan.plannedStartOn || !plan.plannedEndOn) return null;
  return { start: plan.plannedStartOn, end: plan.plannedEndOn };
}

export function emptyGanttPlan(task: RowTask): TaskPlanDTO {
  return {
    taskId: task.id, taskUpdatedAt: task.updatedAt, dueDate: task.dueDate,
    plannedStartOn: null, plannedEndOn: null, planningVersion: 0, groupId: null, canEditPlan: false,
    parentDatesMode: null, rollupStartOn: null, rollupEndOn: null,
  };
}

/** Việc không có bước, hoặc một bước: ngày kết thúc đã qua hoặc vượt hạn cam kết. */
export function taskEndLate(task: Pick<RowTask, "status" | "dueDate">, end: ISODate | null | undefined, today: ISODate) {
  if (!end || isClosedTaskStatus(task.status)) return false;
  return end < today || Boolean(task.dueDate && end > isoToDateVN(task.dueDate));
}

export function parentEndLate(
  plan: TaskPlanDTO,
  steps: readonly { status: string; dueDate: string | null; plannedEndOn: ISODate | null }[],
  today: ISODate,
  parentStatus = "",
) {
  if (isClosedTaskStatus(parentStatus)) return false;
  const range = baseGanttRange(plan);
  if (!range) return false;
  if (plan.dueDate && range.end > isoToDateVN(plan.dueDate)) return true;
  if (plan.parentDatesMode === "MANUAL" && plan.rollupStartOn && plan.rollupEndOn &&
      (plan.rollupStartOn < range.start || plan.rollupEndOn > range.end)) return true;
  return steps.some((step) => taskEndLate(step, step.plannedEndOn, today));
}

export function buildGanttRows<T extends RowTask>({
  tasks: allTasks, plans, timeline, today, currentUserId, level, collapsedParents,
  collapsedGroups = new Set<string>(), pic = "", status = "ALL", adding, addingStep,
}: {
  tasks: readonly T[]; plans: ReadonlyMap<string, TaskPlanDTO>; timeline: Pick<ProjectTimelineDTO, "groups" | "taskSteps">;
  today: ISODate; currentUserId?: string; level: GanttLevel; collapsedParents: ReadonlySet<string>;
  collapsedGroups?: ReadonlySet<string>;
  /** Người phụ trách cần xem: rỗng là tất cả, UNASSIGNED_PIC là việc chưa giao. */
  pic?: string; status?: GanttStatusFilter; adding: string | null; addingStep: string | null;
}): GanttRow<T>[] {
  const visibleTasks = allTasks.filter((task) => task.status !== TASK_CANCELLED);

  const result: GanttRow<T>[] = [{ kind: "milestones", key: "milestones" }];
  const planOf = (task: T) => plans.get(task.id);
  const rangeOfTask = (task: T) => {
    const plan = planOf(task);
    return plan ? baseGanttRange(plan) : null;
  };
  // Trễ hạn khớp đúng với ô Kết thúc đang đỏ trên dòng đó.
  const isLate = (task: T): boolean => {
    const plan = planOf(task);
    if (!plan) return false;
    const kids = allChildrenOf.get(task.id);
    return kids?.length
      ? parentEndLate(plan, kids.map((kid) => ({ ...kid, plannedEndOn: planOf(kid)?.plannedEndOn ?? null })), today, task.status)
      : taskEndLate(task, baseGanttRange(plan)?.end, today);
  };
  const matchesTask = (task: T): boolean => {
    if (level === "MINE" && (!currentUserId || task.assigneeId !== currentUserId)) return false;
    if (pic && (pic === UNASSIGNED_PIC ? task.assigneeId !== null : task.assigneeId !== pic)) return false;
    if (status === "OPEN" && isClosedTaskStatus(task.status)) return false;
    return status !== "LATE" || isLate(task);
  };
  // Lọc thu hẹp danh sách: giai đoạn trống thì ẩn. "Chỉ việc" giữ nguyên mọi việc nên không tính.
  const narrowing = level === "MINE" || level === "STEPS" || pic !== "" || status !== "ALL";

  // W-63: mọi bước đi ngay dưới việc cha (kể cả bước chưa có lịch hoặc đã huỷ), không xếp theo nhóm riêng.
  const visibleIds = new Set(visibleTasks.map((task) => task.id));
  const allById = new Map(allTasks.map((task) => [task.id, task]));
  const allChildrenOf = new Map<string, T[]>();
  for (const item of timeline.taskSteps) {
    const child = allById.get(item.taskId);
    if (!child || !item.parentTaskId || !visibleIds.has(item.parentTaskId)) continue;
    allChildrenOf.set(item.parentTaskId, [...(allChildrenOf.get(item.parentTaskId) ?? []), child]);
  }
  const childIds = new Set([...allChildrenOf.values()].flat().map((task) => task.id));
  const roots = visibleTasks.filter((task) => {
    if (childIds.has(task.id)) return false;
    const kids = allChildrenOf.get(task.id) ?? [];
    if (level === "STEPS") return kids.some(matchesTask);
    if (!narrowing) return true;
    return matchesTask(task) || kids.some(matchesTask);
  });
  const planned = roots.filter((task) => rangeOfTask(task));
  const unplanned = roots.filter((task) => !rangeOfTask(task));
  let rootSeq = 0;
  const pushTask = (task: T, plan: TaskPlanDTO, depth: number) => {
    const stt = stableNo.get(task.id) ?? String(++rootSeq);
    const allKids = (allChildrenOf.get(task.id) ?? [])
      .map((child) => ({ child, plan: plans.get(child.id) ?? emptyGanttPlan(child) }))
      // Thứ tự bước do người dùng sắp (kéo thả), không theo ngày kết thúc.
      .sort((a, b) => a.child.order - b.child.order || a.child.id.localeCompare(b.child.id));
    const hasChildren = allKids.length > 0;
    const isShell = allKids.some(({ child, plan: childPlan }) => child.status !== TASK_CANCELLED && Boolean(childPlan.plannedStartOn));
    const kidRows: GanttRow<T>[] = allKids
      .map((item, index) => ({ ...item, stt: `${stt}.${index + 1}` }))
      .filter(({ child }) => !narrowing || matchesTask(child))
      .map(({ child, plan: childPlan, stt: childStt }) => ({
        kind: "task",
        key: child.id,
        task: child,
        plan: childPlan,
        depth: level === "STEPS" ? depth : depth + 1,
        stt: childStt,
        sub: true,
      }));
    if (level === "STEPS") {
      result.push(...kidRows);
      return;
    }
    const isCollapsed = collapsedParents.has(task.id);
    result.push({
      kind: "task",
      key: task.id,
      task,
      plan,
      depth,
      stt,
      hasChildren,
      isShell,
      childCount: allKids.length,
      collapsed: isCollapsed,
      stepLate: parentEndLate(plan, allKids.map(({ child, plan }) => ({ ...child, plannedEndOn: plan.plannedEndOn })), today, task.status),
    });
    if (level !== "TASKS" && !isCollapsed) result.push(...kidRows);
    if (addingStep === task.id && level !== "TASKS") {
      result.push({ kind: "addStep", key: `add-step-${task.id}`, parentId: task.id, depth: depth + 1 });
    }
  };
  const groupIds = new Set(timeline.groups.map((group) => group.id));
  const byStart = (a: T, b: T) =>
    rangeOfTask(a)!.start.localeCompare(rangeOfTask(b)!.start) || a.order - b.order || a.id.localeCompare(b.id);

  const descendants = (groupId: string): string[] => {
    const children = timeline.groups.filter((group) => group.parentId === groupId).map((group) => group.id);
    return [groupId, ...children.flatMap(descendants)];
  };

  // STT cố định theo bố cục đầy đủ (không lọc, không thu gọn), để lọc hay thu gọn không đổi số của việc và bước.
  const stableNo = new Map<string, string>();
  {
    let seq = 0;
    const number = (task: T) => stableNo.set(task.id, String(++seq));
    const allRoots = visibleTasks.filter((task) => !childIds.has(task.id));
    const allPlanned = allRoots.filter((task) => rangeOfTask(task));
    const allUnplanned = allRoots.filter((task) => !rangeOfTask(task));
    const walk = (group: TimelineGroupDTO) => {
      allPlanned.filter((task) => planOf(task)!.groupId === group.id).sort(byStart).forEach(number);
      allUnplanned.filter((task) => planOf(task)?.groupId === group.id).sort((a, b) => a.order - b.order).forEach(number);
      timeline.groups
        .filter((child) => child.parentId === group.id)
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .forEach(walk);
    };
    timeline.groups
      .filter((group) => !group.parentId || !groupIds.has(group.parentId))
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .forEach(walk);
    allPlanned.filter((task) => !groupIds.has(planOf(task)!.groupId ?? "")).sort(byStart).forEach(number);
    allUnplanned
      .filter((task) => !groupIds.has(planOf(task)?.groupId ?? ""))
      .sort((a, b) => a.order - b.order)
      .forEach(number);
  }

  const addGroup = (group: TimelineGroupDTO, depth: number, stt: string) => {
    const ids = new Set(descendants(group.id));
    const inGroupPlanned = planned.filter((task) => ids.has(planOf(task)!.groupId ?? ""));
    const inGroupUnplanned = unplanned.filter((task) => ids.has(planOf(task)?.groupId ?? ""));
    const totalInGroup = inGroupPlanned.length + inGroupUnplanned.length;
    if (narrowing && totalInGroup === 0) return;
    const starts = inGroupPlanned.map((task) => rangeOfTask(task)!.start).sort();
    const ends = inGroupPlanned.map((task) => rangeOfTask(task)!.end).sort();
    const isCollapsed = collapsedGroups.has(group.id);
    result.push({
      kind: "group",
      key: `g-${group.id}`,
      group,
      depth,
      stt,
      span: starts.length ? [starts[0], ends[ends.length - 1]] : null,
      taskCount: totalInGroup,
      collapsed: isCollapsed,
    });
    if (isCollapsed) return;
    planned
      .filter((task) => planOf(task)!.groupId === group.id)
      .sort(byStart)
      .forEach((task) => pushTask(task, planOf(task)!, depth + 1));
    // Việc đã thuộc nhóm nhưng chưa có lịch nằm ngay trong nhóm, kéo trên dòng để đặt lịch.
    unplanned
      .filter((task) => planOf(task)?.groupId === group.id)
      .sort((a, b) => a.order - b.order)
      .forEach((task) => pushTask(task, planOf(task)!, depth + 1));
    timeline.groups
      .filter((child) => child.parentId === group.id)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .forEach((child, index) => addGroup(child, depth + 1, `${stt}.${index + 1}`));
    if (depth === 0 && adding === `add-${group.id}`) result.push({ kind: "add", key: `add-${group.id}`, groupId: group.id, depth: 1 });
  };

  timeline.groups
    .filter((group) => !group.parentId || !groupIds.has(group.parentId))
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .forEach((group, index) => addGroup(group, 0, String(index + 1)));

  const ungrouped = planned.filter((task) => !groupIds.has(planOf(task)!.groupId ?? "")).sort(byStart);
  if (ungrouped.length) {
    const collapsed = collapsedGroups.has("s-ungrouped");
    result.push({ kind: "section", key: "s-ungrouped", label: "Chưa xếp nhóm", count: ungrouped.length, collapsed });
    if (!collapsed) ungrouped.forEach((task) => pushTask(task, planOf(task)!, 1));
  }
  const looseUnplanned = unplanned.filter((task) => !groupIds.has(planOf(task)?.groupId ?? ""));
  if (!narrowing || looseUnplanned.length > 0) {
    const collapsed = collapsedGroups.has("s-unplanned");
    result.push({ kind: "section", key: "s-unplanned", label: "Chưa lên kế hoạch", count: looseUnplanned.length, collapsed });
    if (!collapsed) {
      looseUnplanned
        .sort((a, b) => a.order - b.order)
        .forEach((task) => pushTask(task, plans.get(task.id) ?? emptyGanttPlan(task), 1));
      if (adding === "add-none") result.push({ kind: "add", key: "add-none", groupId: null, depth: 1 });
    }
  }
  return result;
}
