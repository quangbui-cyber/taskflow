"use client";

import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type ReactNode,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  GripVertical,
  Plus,
  Settings2,
  UserRound,
} from "lucide-react";
import Avatar from "@/components/Avatar";
import { useInteraction } from "@/components/InteractionProvider";
import { addSubtaskAction, previewTaskPlanAction, saveTaskPlanAction, setStepParentAction } from "@/app/actions/workloadTimeline";
import { createTask, moveTask, updateTask } from "@/app/actions/tasks";
import { isClosedTaskStatus, STATUSES, TASK_CANCELLED, type MemberDTO, type TaskDTO } from "@/lib/types";
import type {
  ISODate,
  ProjectTimelineDTO,
  TaskPlanDTO,
  TimelineConflictDTO,
  TimelineGroupDTO,
} from "@/lib/workload/stageAContract";
import {
  addDays,
  diffDays,
  eachDay,
  formatDayMonth,
  formatRange,
  isoToDateVN,
  isoWeekday,
  isWorkingDay,
  weekdayShort,
} from "@/lib/workload/timelineDates";
import TimelineStructureEditor, { type StructureTab } from "@/components/workload/TimelineStructureEditor";
import TemplateDialog, { type TemplateMode } from "@/components/workload/TemplateDialog";
import EventCountdown from "@/components/workload/EventCountdown";
import { readGanttPrefs, writeGanttPrefs, type GanttLevel } from "@/components/workload/ganttPrefs";

type Scale = "week" | "month" | "quarter";
type StatusFilter = "ALL" | "OPEN" | "LATE";
const DAY_WIDTH: Record<Scale, number> = { week: 48, month: 28, quarter: 12 };
const SCALE_LABEL: Record<Scale, string> = { week: "Tuần", month: "Tháng", quarter: "Quý" };
const ROW_H = 40;
const HEADER_H = 48;
const SUB_H = 28;
const ADD_H = 32;
const LEFT_MIN = 300;
const LEFT_MAX = 760;

type Draft = { taskId: string; start: ISODate; end: ISODate };
type Pending = Draft & { conflicts: TimelineConflictDTO[] | null; error: string | null; askParent?: boolean };

type Row =
  | { kind: "milestones"; key: string }
  | { kind: "group"; key: string; group: TimelineGroupDTO; depth: number; stt: string; span: [ISODate, ISODate] | null; taskCount: number; collapsed: boolean }
  | { kind: "section"; key: string; label: string; count: number; collapsed: boolean }
  | {
      kind: "task";
      key: string;
      task: TaskDTO;
      plan: TaskPlanDTO;
      depth: number;
      stt: string;
      sub?: boolean;
      hasChildren?: boolean;
      isShell?: boolean;
      childCount?: number;
      collapsed?: boolean;
      /** Việc cha: có bước chưa xong đang trễ. */
      stepLate?: boolean;
    }
  | { kind: "add"; key: string; groupId: string | null; depth: number }
  | { kind: "addStep"; key: string; parentId: string; depth: number };

/** Kéo dòng ở bảng trái: gắn vào việc cha, chèn giữa các bước, hoặc thả lên giai đoạn để tách khỏi việc cha. */
type RowDrag = { taskId: string; parentId: string | null };
type DropTarget =
  | { kind: "attach"; parentId: string }
  | { kind: "insert"; parentId: string; refId: string; side: "before" | "after" }
  | { kind: "detach"; rowKey: string };

const sameTarget = (a: DropTarget | null, b: DropTarget | null) => JSON.stringify(a) === JSON.stringify(b);

const LG_QUERY = "(min-width: 1024px)";
function subscribeLg(callback: () => void) {
  const query = globalThis.matchMedia?.(LG_QUERY);
  query?.addEventListener("change", callback);
  return () => query?.removeEventListener("change", callback);
}

const LEVEL_LABEL: Record<GanttLevel, string> = {
  ALL: "Tất cả",
  TASKS: "Chỉ việc",
  STEPS: "Chỉ bước",
  MINE: "Việc của tôi",
};

/** Chữ trạng thái. Cần làm để xám vì đỏ dành cho ô Kết thúc trễ hạn. */
const STATUS_TEXT: Record<string, string> = {
  TODO: "text-zinc-600",
  IN_PROGRESS: "text-blue-700",
  DONE: "text-emerald-700",
};

const STATUS_DOT: Record<string, string> = {
  TODO: "bg-zinc-300",
  IN_PROGRESS: "bg-blue-500",
  DONE: "bg-emerald-500",
};

type MenuOption = {
  value: string;
  label: string;
  leading?: ReactNode;
  tone?: string;
};

type OpenMenu = {
  id: string;
  rect: DOMRect;
  value: string;
  options: MenuOption[];
  minWidth?: number;
  onSelect: (value: string) => void;
};

/** Cột bảng bên trái, theo file Master Plan: STT, Công việc, PIC, Trạng thái, Bắt đầu, Kết thúc, Ngày. */
const COL = {
  stt: "hidden w-10 shrink-0 lg:block",
  pic: "w-6 shrink-0 truncate sm:w-[96px]",
  status: "hidden w-[84px] shrink-0 truncate lg:block",
  date: "hidden w-[52px] shrink-0 lg:block",
  days: "hidden w-9 shrink-0 lg:block",
};

const indent = (depth: number) => 12 + depth * 12;

/** Tên gọi: chữ cuối của họ tên tiếng Việt. */
function shortName(name: string): string {
  return name.trim().split(/\s+/).pop() ?? name;
}

export default function ProjectTimeline({
  projectId,
  tasks,
  members,
  currentUserId,
  timeline,
  window,
  plans,
  conflicts,
  onPlansChange,
  onOpenTask,
  toolbarStart,
  toolbarEnd,
}: {
  projectId: string;
  tasks: TaskDTO[];
  members: MemberDTO[];
  currentUserId?: string;
  timeline: ProjectTimelineDTO;
  window: { from: ISODate; to: ISODate };
  plans: Map<string, TaskPlanDTO>;
  conflicts: TimelineConflictDTO[];
  onPlansChange: (plan: TaskPlanDTO, conflicts: TimelineConflictDTO[]) => void;
  onOpenTask: (taskId: string) => void;
  /** Phần tử thêm vào đầu và cuối thanh công cụ Gantt. */
  toolbarStart?: ReactNode;
  toolbarEnd?: ReactNode;
}) {
  const router = useRouter();
  const { notify } = useInteraction();
  const [scale, setScale] = useState<Scale>("month");
  const [filterPic, setFilterPic] = useState<string>("");
  const [filterStatus, setFilterStatus] = useState<StatusFilter>("ALL");
  const [openMenu, setOpenMenu] = useState<OpenMenu | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
  const [collapsedParents, setCollapsedParents] = useState<Set<string>>(() => new Set());
  const [level, setLevel] = useState<GanttLevel>("ALL");
  const [prefsReady, setPrefsReady] = useState(false);
  const [addingStep, setAddingStep] = useState<string | null>(null);
  const [stepDraft, setStepDraft] = useState("");
  const [stepError, setStepError] = useState<string | null>(null);
  const [leftWidth, setLeftWidth] = useState<number | null>(null);
  const [taskOverrides, setTaskOverrides] = useState<Record<string, { assigneeId?: string | null; status?: string }>>({});
  const [syncedTasks, setSyncedTasks] = useState(tasks);
  if (syncedTasks !== tasks) {
    setSyncedTasks(tasks);
    setTaskOverrides({});
  }
  const [pending, setPending] = useState<Pending | null>(null);
  const [drag, setDrag] = useState<Draft | null>(null);
  const [showIssues, setShowIssues] = useState(false);
  const [structureOpen, setStructureOpen] = useState<StructureTab | boolean>(false);
  const [templateMode, setTemplateMode] = useState<TemplateMode | null>(null);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const [justCreated, setJustCreated] = useState<string | null>(null);
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [hover, setHover] = useState<{ taskId: string; day: ISODate } | null>(null);
  const [creating, startCreating] = useTransition();
  const sketchRef = useRef<{ taskId: string; anchor: ISODate; start: ISODate; end: ISODate } | null>(null);
  const resizeRef = useRef<{ startX: number; startW: number } | null>(null);
  const [saving, startSaving] = useTransition();
  const scrollerRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ taskId: string; mode: "move" | "start" | "end"; x: number; start: ISODate; end: ISODate; moved: boolean } | null>(null);
  const previewSeq = useRef(0);
  const [rowDrag, setRowDrag] = useState<RowDrag | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const [moveError, setMoveError] = useState<{ taskId: string; message: string } | null>(null);
  const [movingId, setMovingId] = useState<string | null>(null);
  const moveErrorTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isWide = useSyncExternalStore(subscribeLg, () => Boolean(globalThis.matchMedia?.(LG_QUERY).matches), () => false);

  const dw = DAY_WIDTH[scale];
  const days = useMemo(() => eachDay(window.from, window.to), [window.from, window.to]);
  const trackWidth = days.length * dw;
  const today = timeline.asOf;
  const x = (date: ISODate) => diffDays(window.from, date) * dw;

  const allTasks = useMemo(
    () =>
      tasks.map((task) => {
        const override = taskOverrides[task.id];
        return override ? { ...task, ...override } : task;
      }),
    [tasks, taskOverrides],
  );
  const visibleTasks = useMemo(
    () => allTasks.filter((task) => task.status !== TASK_CANCELLED),
    [allTasks],
  );
  const memberById = new Map(members.map((member) => [member.userId, member]));
  const hasFilter = Boolean(filterPic || filterStatus !== "ALL");

  // W-64: việc có bước và việc cha của từng bước.
  const { parentIds, parentOf } = useMemo(() => {
    const parents = new Set<string>();
    const ofStep = new Map<string, string>();
    for (const item of timeline.taskSteps) {
      if (!item.parentTaskId) continue;
      parents.add(item.parentTaskId);
      ofStep.set(item.taskId, item.parentTaskId);
    }
    return { parentIds: parents, parentOf: ofStep };
  }, [timeline.taskSteps]);

  useEffect(() => {
    // Đọc localStorage sau khi hydrate để HTML máy chủ và máy khách khớp nhau.
    const saved = readGanttPrefs(currentUserId, projectId);
    if (saved) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setCollapsedParents(new Set(saved.collapsed));
      setLevel(saved.level === "MINE" && !currentUserId ? "ALL" : saved.level);
    }
    setPrefsReady(true);
  }, [currentUserId, projectId]);

  useEffect(() => {
    if (!prefsReady) return;
    writeGanttPrefs(currentUserId, projectId, { collapsed: [...collapsedParents], level });
  }, [prefsReady, currentUserId, projectId, collapsedParents, level]);

  const unassignedLeading = (
    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-dashed border-zinc-300 text-zinc-400" aria-hidden="true">
      <UserRound size={11} />
    </span>
  );

  const memberOptions = useMemo<MenuOption[]>(
    () =>
      members.map((member) => ({
        value: member.userId,
        label: member.user.name,
        leading: <Avatar id={member.userId} name={member.user.name} avatarUrl={member.user.avatarUrl} className="h-5 w-5 shrink-0 text-[9px]" />,
      })),
    [members],
  );

  const picFilterOptions = useMemo<MenuOption[]>(
    () => [
      { value: "", label: "Tất cả PIC" },
      { value: "__unassigned__", label: "Chưa giao", leading: unassignedLeading },
      ...memberOptions,
    ],
    [memberOptions],
  );

  const levelOptions = useMemo<MenuOption[]>(
    () =>
      (Object.keys(LEVEL_LABEL) as GanttLevel[])
        .filter((key) => key !== "MINE" || Boolean(currentUserId))
        .map((key) => ({ value: key, label: LEVEL_LABEL[key] })),
    [currentUserId],
  );

  const statusFilterOptions = useMemo<MenuOption[]>(
    () => [
      { value: "ALL", label: "Tất cả trạng thái" },
      { value: "OPEN", label: "Chưa xong", leading: <span className="h-2 w-2 shrink-0 rounded-full bg-amber-400" aria-hidden="true" /> },
      { value: "LATE", label: "Trễ hạn", leading: <span className="h-2 w-2 shrink-0 rounded-full bg-red-500" aria-hidden="true" />, tone: "text-red-700" },
    ],
    [],
  );

  const rowPicOptions = useMemo<MenuOption[]>(
    () => [{ value: "", label: "Chưa giao", leading: unassignedLeading }, ...memberOptions],
    [memberOptions],
  );

  const rowStatusOptions = useMemo<MenuOption[]>(
    () =>
      STATUSES.map((item) => ({
        value: item.key,
        label: item.label,
        leading: <span className={`h-2 w-2 shrink-0 rounded-full ${STATUS_DOT[item.key] ?? "bg-zinc-300"}`} aria-hidden="true" />,
        tone: STATUS_TEXT[item.key],
      })),
    [],
  );

  function toggleDropdown(
    event: React.MouseEvent<HTMLButtonElement>,
    config: Omit<OpenMenu, "rect">,
  ) {
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    setOpenMenu((current) => (current?.id === config.id ? null : { ...config, rect }));
  }

  useEffect(() => {
    if (!openMenu) return;
    const scroller = scrollerRef.current;
    const close = () => setOpenMenu(null);
    scroller?.addEventListener("scroll", close, { passive: true });
    return () => {
      scroller?.removeEventListener("scroll", close);
    };
  }, [openMenu]);

  const { milestoneItems, milestonesHeight } = useMemo(() => {
    const inWindow = timeline.milestones
      .filter((milestone) => milestone.onDate >= window.from && milestone.onDate <= window.to)
      .sort((a, b) => a.onDate.localeCompare(b.onDate) || a.title.localeCompare(b.title, "vi"));
    const laneEnds: number[] = [];
    const items = inWindow.map((milestone) => {
      const startX = diffDays(window.from, milestone.onDate) * dw + dw / 2 - 1;
      const extraChars = milestone.isEventDay ? 8 : 0;
      const estimatedW = Math.max(88, (milestone.title.length + extraChars) * 6.8 + 20);
      let lane = laneEnds.findIndex((endX) => startX >= endX + 8);
      if (lane === -1) {
        lane = laneEnds.length;
        laneEnds.push(startX + estimatedW);
      } else {
        laneEnds[lane] = startX + estimatedW;
      }
      return { milestone, lane, left: startX };
    });
    const lanes = Math.max(1, laneEnds.length);
    return { milestoneItems: items, milestonesHeight: Math.max(ROW_H, lanes * 22 + 12) };
  }, [timeline.milestones, window.from, window.to, dw]);

  const rows = useMemo<Row[]>(() => {
    const result: Row[] = [{ kind: "milestones", key: "milestones" }];
    const planOf = (task: TaskDTO) => plans.get(task.id);
    const rangeOfTask = (task: TaskDTO) => {
      const plan = planOf(task);
      return plan ? baseRange(plan) : null;
    };
    const matchesTask = (task: TaskDTO): boolean => {
      if (level === "MINE" && (!currentUserId || task.assigneeId !== currentUserId)) return false;
      if (filterPic === "__unassigned__" && task.assigneeId) return false;
      if (filterPic && filterPic !== "__unassigned__" && task.assigneeId !== filterPic) return false;
      if (filterStatus === "OPEN" && isClosedTaskStatus(task.status)) return false;
      if (filterStatus === "LATE") {
        if (isClosedTaskStatus(task.status)) return false;
        const end = rangeOfTask(task)?.end;
        if (!end) return false;
        const due = task.dueDate ? isoToDateVN(task.dueDate) : null;
        if (!(due && end > due) && !(end < today)) return false;
      }
      return true;
    };
    const isStepLate = (step: TaskDTO): boolean => {
      if (isClosedTaskStatus(step.status)) return false;
      const end = planOf(step)?.plannedEndOn;
      if (!end) return false;
      const due = step.dueDate ? isoToDateVN(step.dueDate) : null;
      return Boolean(due && end > due) || end < today;
    };
    // Lọc thu hẹp danh sách: giai đoạn trống thì ẩn. "Chỉ việc" giữ nguyên mọi việc nên không tính.
    const narrowing = hasFilter || level === "MINE" || level === "STEPS";

    // W-63: mọi bước đi ngay dưới việc cha (kể cả bước chưa có lịch hoặc đã huỷ), không xếp theo nhóm riêng.
    const visibleIds = new Set(visibleTasks.map((task) => task.id));
    const allById = new Map(allTasks.map((task) => [task.id, task]));
    const allChildrenOf = new Map<string, TaskDTO[]>();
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
    const pushTask = (task: TaskDTO, plan: TaskPlanDTO, depth: number) => {
      const stt = stableNo.get(task.id) ?? String(++rootSeq);
      const allKids = (allChildrenOf.get(task.id) ?? [])
        .map((child) => ({ child, plan: plans.get(child.id) ?? emptyPlan(child) }))
        // Thứ tự bước do người dùng sắp (kéo thả), không theo ngày kết thúc.
        .sort((a, b) => a.child.order - b.child.order || a.child.id.localeCompare(b.child.id));
      const hasChildren = allKids.length > 0;
      const isShell = allKids.some(({ child, plan: childPlan }) => child.status !== TASK_CANCELLED && Boolean(childPlan.plannedStartOn));
      const kidRows: Row[] = allKids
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
        stepLate: allKids.some(({ child }) => isStepLate(child)),
      });
      if (level !== "TASKS" && !isCollapsed) result.push(...kidRows);
      if (addingStep === task.id && level !== "TASKS") {
        result.push({ kind: "addStep", key: `add-step-${task.id}`, parentId: task.id, depth: depth + 1 });
      }
    };
    const groupIds = new Set(timeline.groups.map((group) => group.id));
    const byStart = (a: TaskDTO, b: TaskDTO) =>
      (rangeOfTask(a)!.start + a.order).localeCompare(rangeOfTask(b)!.start + b.order);

    const descendants = (groupId: string): string[] => {
      const children = timeline.groups.filter((group) => group.parentId === groupId).map((group) => group.id);
      return [groupId, ...children.flatMap(descendants)];
    };

    // STT cố định theo bố cục đầy đủ (không lọc, không thu gọn), để lọc hay thu gọn không đổi số của việc và bước.
    const stableNo = new Map<string, string>();
    {
      let seq = 0;
      const number = (task: TaskDTO) => stableNo.set(task.id, String(++seq));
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
          .forEach((task) => pushTask(task, plans.get(task.id) ?? emptyPlan(task), 1));
        if (adding === "add-none") result.push({ kind: "add", key: "add-none", groupId: null, depth: 1 });
      }
    }
    return result;
  }, [allTasks, visibleTasks, plans, timeline.groups, timeline.taskSteps, adding, addingStep, filterPic, filterStatus, level, currentUserId, hasFilter, today, collapsedGroups, collapsedParents]);

  const stepProgress = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of timeline.taskSteps) {
      if (item.stepTotal > 0) map.set(item.taskId, `${item.stepDone}/${item.stepTotal}`);
    }
    return map;
  }, [timeline.taskSteps]);

  const firstGroupId = timeline.groups
    .filter((group) => !group.parentId)
    .sort((a, b) => a.sortOrder - b.sortOrder)[0]?.id;

  const rowIndexOf = useMemo(() => {
    const map = new Map<string, number>();
    let offset = 0;
    rows.forEach((row) => {
      if (row.kind === "task") map.set(row.task.id, offset);
      offset += rowHeight(row, milestonesHeight);
    });
    return map;
  }, [rows, milestonesHeight]);


  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const left = Math.max(0, x(addDays(today, -3)));
    scroller.scrollLeft = left;
    // Trình duyệt có thể khôi phục vị trí cuộn sau khi hydrate; đặt lại ở frame kế tiếp.
    const frame = requestAnimationFrame(() => {
      scroller.scrollLeft = left;
    });
    return () => cancelAnimationFrame(frame);
    // Cuộn tới hôm nay khi đổi tỉ lệ.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scale]);

  function scrollToToday() {
    scrollerRef.current?.scrollTo({ left: Math.max(0, x(addDays(today, -3))), behavior: "smooth" });
  }

  function displayed(plan: TaskPlanDTO): { start: ISODate; end: ISODate } | null {
    if (drag?.taskId === plan.taskId) return drag;
    if (pending?.taskId === plan.taskId) return pending;
    return baseRange(plan);
  }

  function stage(draft: Draft) {
    const plan = plans.get(draft.taskId);
    if (!plan) return;
    const current = baseRange(plan);
    if (current?.start === draft.start && current?.end === draft.end) {
      setPending(null);
      return;
    }
    const seq = ++previewSeq.current;
    setPending({ ...draft, conflicts: null, error: null });
    previewTaskPlanAction({
      taskId: draft.taskId,
      expectedPlanningVersion: plan.planningVersion,
      plannedStartOn: draft.start,
      plannedEndOn: draft.end,
    }).then((result) => {
      if (seq !== previewSeq.current) return;
      setPending((current) =>
        current && current.taskId === draft.taskId
          ? result.ok
            ? { ...current, conflicts: result.data.conflicts }
            : { ...current, conflicts: [], error: result.message }
          : current,
      );
    });
  }

  /** `extendParent` chỉ gửi sau khi người dùng trả lời "Nới khoảng ngày việc cha?". */
  function confirmPending(extendParent?: boolean) {
    if (!pending) return;
    const plan = plans.get(pending.taskId);
    if (!plan) return;
    const isParent = plan.parentDatesMode !== null;
    const isStep = parentOf.has(pending.taskId);
    startSaving(async () => {
      const result = await saveTaskPlanAction(projectId, {
        taskId: pending.taskId,
        expectedPlanningVersion: plan.planningVersion,
        plannedStartOn: pending.start,
        plannedEndOn: pending.end,
        ...(extendParent === undefined ? {} : { extendParent }),
      });
      if (!result.ok) {
        if (result.code === "PARENT_RANGE") {
          setPending((current) => (current ? { ...current, askParent: true, error: null } : current));
          return;
        }
        setPending((current) => (current ? { ...current, askParent: false, error: result.message } : current));
        if (result.code === "STALE") router.refresh();
        return;
      }
      // Lưu lịch thẳng lên việc cha (kéo thanh cha): ngày cha thôi tự trải theo bước.
      onPlansChange(isParent ? { ...result.data.plan, parentDatesMode: "MANUAL" } : result.data.plan, result.data.conflicts);
      setPending(null);
      notify("Đã lưu lịch mới");
      // Ngày cha và khoảng các bước đổi theo, lấy lại từ máy chủ.
      if (isParent || isStep) router.refresh();
    });
  }

  function dayAt(event: ReactPointerEvent<HTMLElement>): ISODate {
    const rect = event.currentTarget.getBoundingClientRect();
    return addDays(window.from, Math.max(0, Math.floor((event.clientX - rect.left) / dw)));
  }

  /** Kéo trên dòng việc chưa có lịch để vẽ lịch, rồi xác nhận như khi dời thanh. */
  function onTrackPointerDown(event: ReactPointerEvent<HTMLDivElement>, plan: TaskPlanDTO, hasRange: boolean) {
    if (hasRange || !plan.canEditPlan || event.button !== 0 || pending) return;
    const day = dayAt(event);
    sketchRef.current = { taskId: plan.taskId, anchor: day, start: day, end: day };
    event.currentTarget.setPointerCapture(event.pointerId);
    setHover(null);
    setJustCreated(null);
    setDrag({ taskId: plan.taskId, start: day, end: day });
  }

  function onTrackPointerMove(event: ReactPointerEvent<HTMLDivElement>, plan: TaskPlanDTO, hasRange: boolean) {
    const sketch = sketchRef.current;
    if (sketch) {
      const day = dayAt(event);
      sketch.start = day < sketch.anchor ? day : sketch.anchor;
      sketch.end = day > sketch.anchor ? day : sketch.anchor;
      setDrag({ taskId: sketch.taskId, start: sketch.start, end: sketch.end });
      return;
    }
    if (hasRange || !plan.canEditPlan || pending) return;
    const day = dayAt(event);
    if (hover?.taskId !== plan.taskId || hover.day !== day) setHover({ taskId: plan.taskId, day });
  }

  function onTrackPointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const sketch = sketchRef.current;
    if (!sketch) return;
    const day = dayAt(event);
    const start = day < sketch.anchor ? day : sketch.anchor;
    const end = day > sketch.anchor ? day : sketch.anchor;
    sketchRef.current = null;
    setDrag(null);
    stage({ taskId: sketch.taskId, start, end });
  }

  function createInRow(groupId: string | null) {
    const title = draftTitle.trim();
    if (!title) return;
    startCreating(async () => {
      const form = new FormData();
      form.set("projectId", projectId);
      form.set("title", title);
      form.set("status", "TODO");
      const result = await createTask({}, form);
      if (result.error || !result.taskId) {
        notify({ message: result.error ?? "Chưa tạo được việc", tone: "error" });
        return;
      }
      if (groupId) {
        const placed = await saveTaskPlanAction(projectId, { taskId: result.taskId, expectedPlanningVersion: 0, plannedStartOn: null, plannedEndOn: null, groupId });
        if (!placed.ok) notify({ message: `Đã tạo việc, chưa xếp được vào nhóm: ${placed.message}`, tone: "error" });
      }
      setDraftTitle("");
      setJustCreated(result.taskId);
      router.refresh();
    });
  }

  function toggleGroup(id: string) {
    setCollapsedGroups((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function expandAllParents() {
    setCollapsedParents(new Set());
  }

  function collapseAllParents() {
    setCollapsedParents(new Set(parentIds));
  }

  function startAddingStep(parentId: string) {
    setCollapsedParents((current) => {
      if (!current.has(parentId)) return current;
      const next = new Set(current);
      next.delete(parentId);
      return next;
    });
    setAddingStep(parentId);
    setStepDraft("");
    setStepError(null);
  }

  /** Thêm bước nhanh dưới việc cha. Enter thêm tiếp, ô nhập giữ nguyên. */
  function createStep(parentId: string) {
    const title = stepDraft.trim();
    if (!title || creating) return;
    startCreating(async () => {
      const result = await addSubtaskAction(projectId, parentId, title);
      if (!result.ok) {
        setStepError(result.blockers?.length ? `Gỡ trước: ${result.blockers.join(", ")}` : result.message);
        return;
      }
      setStepDraft("");
      setStepError(null);
      setJustCreated(result.data.taskId);
      router.refresh();
    });
  }

  function toggleParent(taskId: string) {
    setCollapsedParents((current) => {
      const next = new Set(current);
      if (next.has(taskId)) next.delete(taskId);
      else next.add(taskId);
      return next;
    });
  }

  // ---------- Kéo dòng ở bảng trái: gắn bước, tách bước, sắp lại thứ tự bước ----------

  /** Chỉ kéo khi xem đủ cấp (Tất cả, Việc của tôi) và màn hình rộng. Cảm ứng dùng hộp thoại việc. */
  const canReorganize = isWide && (level === "ALL" || level === "MINE");

  useEffect(
    () => () => {
      if (moveErrorTimer.current) clearTimeout(moveErrorTimer.current);
      if (highlightTimer.current) clearTimeout(highlightTimer.current);
    },
    [],
  );

  function siblingsOf(parentId: string): TaskDTO[] {
    const byId = new Map(allTasks.map((task) => [task.id, task]));
    return timeline.taskSteps
      .filter((item) => item.parentTaskId === parentId)
      .map((item) => byId.get(item.taskId))
      .filter((task): task is TaskDTO => Boolean(task))
      .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  }

  function rowDropTarget(event: ReactDragEvent<HTMLElement>, row: Row): DropTarget | null {
    const dragged = rowDrag;
    if (!dragged) return null;
    if (row.kind === "group" || row.kind === "section") {
      return dragged.parentId ? { kind: "detach", rowKey: row.key } : null;
    }
    if (row.kind !== "task" || row.task.id === dragged.taskId || !row.plan.canEditPlan) return null;
    if (row.sub) {
      const parentId = parentOf.get(row.task.id);
      if (!parentId || plans.get(parentId)?.canEditPlan === false) return null;
      const rect = event.currentTarget.getBoundingClientRect();
      return { kind: "insert", parentId, refId: row.task.id, side: event.clientY < rect.top + rect.height / 2 ? "before" : "after" };
    }
    if (dragged.parentId === row.task.id) return null;
    return { kind: "attach", parentId: row.task.id };
  }

  function onRowDragOver(event: ReactDragEvent<HTMLElement>, row: Row) {
    if (!rowDrag) return;
    event.stopPropagation();
    const target = rowDropTarget(event, row);
    if (!target) {
      event.dataTransfer.dropEffect = "none";
      if (dropTarget) setDropTarget(null);
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    if (!sameTarget(target, dropTarget)) setDropTarget(target);
  }

  function endRowDrag() {
    setRowDrag(null);
    setDropTarget(null);
  }

  function onRowDrop(event: ReactDragEvent<HTMLElement>, row: Row) {
    const dragged = rowDrag;
    const target = rowDropTarget(event, row);
    endRowDrag();
    if (!dragged || !target) return;
    event.preventDefault();
    event.stopPropagation();
    applyRowMove(dragged, target);
  }

  function showMoveError(taskId: string, message: string) {
    if (moveErrorTimer.current) clearTimeout(moveErrorTimer.current);
    setMoveError({ taskId, message });
    moveErrorTimer.current = setTimeout(() => setMoveError(null), 4000);
  }

  function flashRow(taskId: string) {
    if (highlightTimer.current) clearTimeout(highlightTimer.current);
    setJustCreated(taskId);
    highlightTimer.current = setTimeout(() => setJustCreated((current) => (current === taskId ? null : current)), 1600);
  }

  function applyRowMove(dragged: RowDrag, target: DropTarget) {
    const task = allTasks.find((item) => item.id === dragged.taskId);
    if (!task) return;
    const parentId = target.kind === "detach" ? null : target.parentId;
    // Thứ tự mới trong khối bước của việc cha đích.
    let reorder: { id: string; status: string; order: number }[] = [];
    if (parentId) {
      const current = siblingsOf(parentId);
      const others = current.filter((item) => item.id !== task.id);
      const index =
        target.kind === "insert"
          ? others.findIndex((item) => item.id === target.refId) + (target.side === "after" ? 1 : 0)
          : others.length;
      const sequence = [...others];
      sequence.splice(index, 0, task);
      const unchanged = dragged.parentId === parentId && sequence.every((item, i) => item.id === current[i]?.id);
      if (unchanged) return;
      const before = others[index - 1]?.order;
      const after = others[index]?.order;
      const order =
        before !== undefined && after !== undefined
          ? (before + after) / 2
          : before !== undefined
            ? before + 1
            : after !== undefined
              ? after - 1
              : task.order;
      if (before !== undefined && after !== undefined && !(before < order && order < after)) {
        // Thứ tự trùng nhau: đánh lại cả khối.
        reorder = sequence.map((item, i) => ({ id: item.id, status: item.status, order: i + 1 }));
      } else if (order !== task.order) {
        reorder = [{ id: task.id, status: task.status, order }];
      }
    }
    setMovingId(task.id);
    setMoveError(null);
    void (async () => {
      try {
        if (dragged.parentId !== parentId) {
          const result = await setStepParentAction(projectId, task.id, parentId);
          if (!result.ok) {
            showMoveError(task.id, result.blockers?.length ? `Gỡ trước: ${result.blockers.join(", ")}` : result.message);
            return;
          }
        }
        for (const item of reorder) await moveTask(item.id, item.status, item.order);
        if (parentId) {
          setCollapsedParents((current) => {
            if (!current.has(parentId)) return current;
            const next = new Set(current);
            next.delete(parentId);
            return next;
          });
        }
        flashRow(task.id);
        router.refresh();
      } catch {
        showMoveError(task.id, "Chưa chuyển được, thử lại");
        router.refresh();
      } finally {
        setMovingId(null);
      }
    })();
  }

  function onResizePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    const headerLeft = event.currentTarget.parentElement?.getBoundingClientRect().width ?? 600;
    resizeRef.current = { startX: event.clientX, startW: Math.round(headerLeft) };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onResizePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const state = resizeRef.current;
    if (!state) return;
    const nextW = Math.min(LEFT_MAX, Math.max(LEFT_MIN, state.startW + (event.clientX - state.startX)));
    setLeftWidth(Math.round(nextW));
  }

  function onResizePointerUp() {
    resizeRef.current = null;
  }

  function quickUpdateTask(taskId: string, patch: { assigneeId?: string | null; status?: string }) {
    setTaskOverrides((current) => ({ ...current, [taskId]: { ...current[taskId], ...patch } }));
    updateTask(taskId, patch).then((res) => {
      if (res?.error) {
        setTaskOverrides((current) => {
          const next = { ...current };
          delete next[taskId];
          return next;
        });
        notify({ message: res.error, tone: "error" });
        return;
      }
      router.refresh();
    });
  }

  function startAdding(key: string) {
    setAddMenuOpen(false);
    if (key.startsWith("add-") && key !== "add-none") {
      const gid = key.slice(4);
      setCollapsedGroups((current) => {
        if (!current.has(gid)) return current;
        const next = new Set(current);
        next.delete(gid);
        return next;
      });
    } else if (key === "add-none") {
      setCollapsedGroups((current) => {
        if (!current.has("s-unplanned")) return current;
        const next = new Set(current);
        next.delete("s-unplanned");
        return next;
      });
    }
    setAdding(key);
    setDraftTitle("");
  }

  function onBarPointerDown(event: ReactPointerEvent<HTMLButtonElement>, plan: TaskPlanDTO, current: { start: ISODate; end: ISODate }) {
    if (!plan.canEditPlan || event.button !== 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const offset = event.clientX - rect.left;
    const edge = Math.min(10, rect.width / 3);
    const mode = offset <= edge ? "start" : offset >= rect.width - edge ? "end" : "move";
    dragRef.current = { taskId: plan.taskId, mode, x: event.clientX, start: current.start, end: current.end, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onBarPointerMove(event: ReactPointerEvent<HTMLButtonElement>) {
    const state = dragRef.current;
    if (!state) return;
    const delta = Math.round((event.clientX - state.x) / dw);
    if (delta === 0 && !state.moved) return;
    state.moved = true;
    let start = state.start;
    let end = state.end;
    if (state.mode === "move") {
      start = addDays(state.start, delta);
      end = addDays(state.end, delta);
    } else if (state.mode === "start") {
      start = addDays(state.start, delta);
      if (start > end) start = end;
    } else {
      end = addDays(state.end, delta);
      if (end < start) end = start;
    }
    setDrag({ taskId: state.taskId, start, end });
  }

  function onBarPointerUp(plan: TaskPlanDTO) {
    const state = dragRef.current;
    dragRef.current = null;
    if (!state) return;
    if (!state.moved) {
      onOpenTask(plan.taskId);
      return;
    }
    const final = drag;
    setDrag(null);
    if (final) stage(final);
  }

  function onBarKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>, plan: TaskPlanDTO, current: { start: ISODate; end: ISODate }) {
    if (event.key === "Escape" && pending) {
      event.preventDefault();
      setPending(null);
      return;
    }
    if (!plan.canEditPlan || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
    event.preventDefault();
    const step = event.key === "ArrowLeft" ? -1 : 1;
    let { start, end } = current;
    if (event.shiftKey) {
      end = addDays(end, step);
      if (end < start) end = start;
    } else if (event.altKey) {
      start = addDays(start, step);
      if (start > end) start = end;
    } else {
      start = addDays(start, step);
      end = addDays(end, step);
    }
    stage({ taskId: plan.taskId, start, end });
  }

  function focusTask(taskId: string) {
    const top = rowIndexOf.get(taskId);
    const plan = plans.get(taskId);
    const scroller = scrollerRef.current;
    if (scroller && top !== undefined) {
      scroller.scrollTo({
        top: Math.max(0, top - ROW_H * 2),
        left: plan?.plannedStartOn ? Math.max(0, x(plan.plannedStartOn) - dw * 3) : scroller.scrollLeft,
        behavior: "smooth",
      });
    }
    requestAnimationFrame(() => document.getElementById(`bar-${taskId}`)?.focus({ preventScroll: true }));
  }

  const pendingTask = pending ? tasks.find((task) => task.id === pending.taskId) : null;
  // Chỉ hiện cảnh báo liên quan task đang dời: chính nó hoặc liên kết phụ thuộc chạm tới nó.
  const pendingConflicts = pending?.conflicts?.filter((conflict) => {
    if (conflict.taskId === pending.taskId) return true;
    const dep = conflict.dependencyId ? timeline.dependencies.find((item) => item.id === conflict.dependencyId) : null;
    return Boolean(dep && (dep.predecessorId === pending.taskId || dep.successorId === pending.taskId));
  }) ?? null;
  const leftW = "w-[var(--tl-left)]";
  const showDates = leftWidth === null || leftWidth >= 480;
  const showStatus = leftWidth === null || leftWidth >= 380;

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-white">
      <div className="flex flex-wrap items-center gap-2 border-b border-zinc-200 px-4 py-2 sm:px-6">
        {toolbarStart}
        <button type="button" onClick={scrollToToday} className="rounded-[8px] px-2.5 py-1.5 text-sm font-medium text-zinc-700 hover:bg-zinc-100">
          Hôm nay
        </button>
        <div className="flex rounded-[8px] bg-zinc-100 p-0.5" role="group" aria-label="Tỉ lệ thời gian">
          {(Object.keys(SCALE_LABEL) as Scale[]).map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={scale === key}
              onClick={() => setScale(key)}
              className={`rounded-[7px] px-2.5 py-1 text-xs font-medium transition-colors ${
                scale === key ? "bg-white text-zinc-950 shadow-sm" : "text-zinc-500 hover:text-zinc-800"
              }`}
            >
              {SCALE_LABEL[key]}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-menu-trigger="filter-pic"
            aria-haspopup="listbox"
            aria-expanded={openMenu?.id === "filter-pic"}
            aria-label="Lọc theo người phụ trách"
            onClick={(event) =>
              toggleDropdown(event, {
                id: "filter-pic",
                value: filterPic,
                options: picFilterOptions,
                minWidth: 210,
                onSelect: (val) => setFilterPic(val),
              })
            }
            className={`inline-flex h-8 items-center gap-1.5 rounded-[8px] border px-2.5 text-xs font-medium transition-colors ${
              filterPic
                ? "border-brand-300 bg-brand-50/70 text-brand-800 hover:bg-brand-50"
                : "border-zinc-200 bg-white text-zinc-700 hover:border-zinc-300 hover:bg-zinc-50"
            }`}
          >
            <span className="max-w-[130px] truncate">
              {picFilterOptions.find((item) => item.value === filterPic)?.label ?? "Tất cả PIC"}
            </span>
            <ChevronDown size={13} className="shrink-0 text-zinc-400" aria-hidden="true" />
          </button>
          <button
            type="button"
            data-menu-trigger="filter-status"
            aria-haspopup="listbox"
            aria-expanded={openMenu?.id === "filter-status"}
            aria-label="Lọc theo trạng thái"
            onClick={(event) =>
              toggleDropdown(event, {
                id: "filter-status",
                value: filterStatus,
                options: statusFilterOptions,
                minWidth: 168,
                onSelect: (val) => setFilterStatus(val as StatusFilter),
              })
            }
            className={`inline-flex h-8 items-center gap-1.5 rounded-[8px] border px-2.5 text-xs font-medium transition-colors ${
              filterStatus !== "ALL"
                ? "border-brand-300 bg-brand-50/70 text-brand-800 hover:bg-brand-50"
                : "border-zinc-200 bg-white text-zinc-700 hover:border-zinc-300 hover:bg-zinc-50"
            }`}
          >
            <span className="truncate">
              {statusFilterOptions.find((item) => item.value === filterStatus)?.label ?? "Tất cả trạng thái"}
            </span>
            <ChevronDown size={13} className="shrink-0 text-zinc-400" aria-hidden="true" />
          </button>
          <button
            type="button"
            data-menu-trigger="filter-level"
            aria-haspopup="listbox"
            aria-expanded={openMenu?.id === "filter-level"}
            aria-label="Lọc theo cấp"
            onClick={(event) =>
              toggleDropdown(event, {
                id: "filter-level",
                value: level,
                options: levelOptions,
                minWidth: 156,
                onSelect: (val) => setLevel(val as GanttLevel),
              })
            }
            className={`inline-flex h-8 items-center gap-1.5 rounded-[8px] border px-2.5 text-xs font-medium transition-colors ${
              level !== "ALL"
                ? "border-brand-300 bg-brand-50/70 text-brand-800 hover:bg-brand-50"
                : "border-zinc-200 bg-white text-zinc-700 hover:border-zinc-300 hover:bg-zinc-50"
            }`}
          >
            <span className="truncate">{LEVEL_LABEL[level]}</span>
            <ChevronDown size={13} className="shrink-0 text-zinc-400" aria-hidden="true" />
          </button>
          {(hasFilter || level !== "ALL") && (
            <button
              type="button"
              onClick={() => {
                setFilterPic("");
                setFilterStatus("ALL");
                setLevel("ALL");
              }}
              className="rounded-[6px] px-2 py-1 text-xs font-medium text-brand-700 hover:bg-brand-50"
            >
              Xoá lọc
            </button>
          )}
        </div>
        {parentIds.size > 0 && level !== "TASKS" && level !== "STEPS" && (
          <div className="flex items-center" role="group" aria-label="Các bước">
            <button
              type="button"
              onClick={expandAllParents}
              disabled={collapsedParents.size === 0}
              className="rounded-[8px] px-2 py-1.5 text-xs font-medium text-zinc-600 hover:bg-zinc-100 disabled:text-zinc-300 disabled:hover:bg-transparent"
            >
              Mở hết
            </button>
            <button
              type="button"
              onClick={collapseAllParents}
              disabled={[...parentIds].every((id) => collapsedParents.has(id))}
              className="rounded-[8px] px-2 py-1.5 text-xs font-medium text-zinc-600 hover:bg-zinc-100 disabled:text-zinc-300 disabled:hover:bg-transparent"
            >
              Thu hết
            </button>
          </div>
        )}
        <div className="ml-auto flex items-center gap-3">
          {toolbarEnd}
          {conflicts.length > 0 && (
            <button
              type="button"
              onClick={() => setShowIssues((value) => !value)}
              aria-expanded={showIssues}
              className="inline-flex items-center gap-1.5 rounded-[8px] bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-amber-800 hover:bg-amber-100"
            >
              <AlertTriangle size={14} aria-hidden="true" />
              {conflicts.length} cảnh báo
            </button>
          )}
          <div
            className="relative"
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setAddMenuOpen(false);
            }}
          >
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={addMenuOpen}
              onClick={() => setAddMenuOpen((value) => !value)}
              className="tf-button-primary !min-h-8 !px-3 !py-1 text-xs"
            >
              <Plus size={14} aria-hidden="true" />
              Thêm
            </button>
            {addMenuOpen && (
              <div role="menu" className="tf-popover-enter absolute right-0 top-full z-50 mt-1.5 w-44 rounded-[12px] border border-zinc-200 bg-white p-1 shadow-sm">
                {[
                  { label: "Việc", onSelect: () => startAdding(firstGroupId ? `add-${firstGroupId}` : "add-none"), show: true },
                  { label: "Giai đoạn", onSelect: () => { setAddMenuOpen(false); setStructureOpen("groups"); }, show: timeline.canEditStructure },
                  { label: "Mốc", onSelect: () => { setAddMenuOpen(false); setStructureOpen("milestones"); }, show: timeline.canEditStructure },
                  { label: "Từ template", onSelect: () => { setAddMenuOpen(false); setTemplateMode("apply"); }, show: timeline.canEditStructure, divider: true },
                  { label: "Lưu thành template", onSelect: () => { setAddMenuOpen(false); setTemplateMode("save"); }, show: true },
                ]
                  .filter((item) => item.show)
                  .map((item) => (
                    <Fragment key={item.label}>
                      {"divider" in item && item.divider && <div role="separator" className="my-1 h-px bg-zinc-100" />}
                      <button
                        type="button"
                        role="menuitem"
                        onClick={item.onSelect}
                        className="flex w-full items-center rounded-[8px] px-2.5 py-1.5 text-left text-sm text-zinc-700 transition-colors duration-150 hover:bg-zinc-50 hover:text-zinc-950"
                      >
                        {item.label}
                      </button>
                    </Fragment>
                  ))}
              </div>
            )}
          </div>
          {(timeline.canEditStructure || timeline.canEditCalendar) && (
            <button type="button" onClick={() => setStructureOpen(true)} className="tf-icon-button" aria-label="Cấu trúc kế hoạch" title="Cấu trúc kế hoạch">
              <Settings2 size={16} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {showIssues && conflicts.length > 0 && (
        <ul className="max-h-40 space-y-1 overflow-y-auto border-b border-zinc-200 bg-amber-50/40 px-4 py-2 sm:px-6">
          {conflicts.map((conflict, index) => (
            <li key={index}>
              <button
                type="button"
                disabled={!conflict.taskId}
                onClick={() => conflict.taskId && focusTask(conflict.taskId)}
                className="flex w-full items-start gap-2 rounded-[6px] px-2 py-1 text-left text-xs text-zinc-700 enabled:hover:bg-white"
              >
                <span className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${conflict.kind === "DEADLINE" || conflict.kind === "FIXED_MILESTONE" ? "bg-red-500" : "bg-amber-500"}`} aria-hidden="true" />
                {conflict.message}
              </button>
            </li>
          ))}
        </ul>
      )}

      <div
        ref={scrollerRef}
        className="tf-timeline relative min-h-0 flex-1 overflow-auto overscroll-contain"
        style={leftWidth !== null ? ({ "--tl-left-lg": `${leftWidth}px` } as CSSProperties) : undefined}
        data-testid="project-timeline"
        onDragOver={() => {
          if (rowDrag && dropTarget) setDropTarget(null);
        }}
      >
        <div className="relative" style={{ width: `calc(${trackWidth}px + var(--tl-left))` }}>
          {/* Đầu bảng: cột bên trái và lịch theo tuần */}
          <div className="sticky top-0 z-40 flex border-b border-zinc-200 bg-white" style={{ height: HEADER_H }}>
            <div className={`${leftW} sticky left-0 z-10 flex shrink-0 items-end border-r border-zinc-200 bg-white pb-2 pr-2 text-[11px] font-semibold text-zinc-500`}>
              <span className={`${COL.stt} pl-3`}>STT</span>
              <span className="min-w-0 flex-1 pl-3">Công việc</span>
              <span className={COL.pic}>PIC</span>
              {showStatus && <span className={COL.status}>Trạng thái</span>}
              {showDates && <span className={COL.date}>Bắt đầu</span>}
              {showDates && <span className={COL.date}>Kết thúc</span>}
              {showDates && <span className={`${COL.days} text-right`}>Ngày</span>}
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Kéo để đổi độ rộng bảng công việc"
                title="Kéo để đổi độ rộng (nhấp đúp để đặt lại)"
                onPointerDown={onResizePointerDown}
                onPointerMove={onResizePointerMove}
                onPointerUp={onResizePointerUp}
                onPointerCancel={onResizePointerUp}
                onDoubleClick={() => setLeftWidth(null)}
                className="absolute inset-y-0 -right-1 hidden w-2 cursor-col-resize items-center justify-center lg:flex group/resize"
              >
                <span className="h-full w-0.5 bg-transparent transition-colors group-hover/resize:bg-brand-400" />
              </div>
            </div>
            <div className="relative shrink-0" style={{ width: trackWidth }}>
              {scale === "quarter" ? <MonthLabels days={days} dw={dw} /> : <WeekLabels days={days} dw={dw} />}
              <div className="absolute inset-x-0 bottom-0 flex h-7">
                {days.map((day) => {
                  const working = isWorkingDay(timeline.calendar, day);
                  const isToday = day === today;
                  const monday = isoWeekday(day) === 1;
                  return (
                    <div
                      key={day}
                      className={`flex shrink-0 flex-col items-center justify-center text-[10px] leading-[1.15] tabular-nums ${monday ? "border-l border-zinc-200" : ""} ${
                        isToday ? "font-bold text-brand-700" : working === false ? "text-zinc-300" : "text-zinc-500"
                      }`}
                      style={{ width: dw }}
                      title={formatDayMonth(day)}
                    >
                      {dw >= 24 && <span>{weekdayShort(day)}</span>}
                      {(dw >= 20 || Number(day.slice(8)) % 5 === 1) && <span>{Number(day.slice(8))}</span>}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Nền: ngày nghỉ, đầu tuần, hôm nay */}
          <div className="pointer-events-none absolute bottom-0 z-0" style={{ top: HEADER_H, left: "var(--tl-left)", width: trackWidth }}>
            {days.map((day) =>
              isWorkingDay(timeline.calendar, day) === false ? (
                <div key={day} className="absolute inset-y-0 bg-zinc-50/70" style={{ left: x(day), width: dw }} />
              ) : isoWeekday(day) === 1 && scale !== "quarter" ? (
                <div key={day} className="absolute inset-y-0 border-l border-zinc-100" style={{ left: x(day) }} />
              ) : null,
            )}
            {today >= window.from && today <= window.to && (
              <div className="absolute inset-y-0 w-0.5 bg-brand-400/70" style={{ left: x(today) + dw / 2 - 1 }} />
            )}
          </div>

          {/* Phụ thuộc: chỉ vẽ cho việc đang chọn */}
          <svg className="pointer-events-none absolute z-10 overflow-visible" style={{ top: HEADER_H, left: "var(--tl-left)", width: trackWidth, height: rows.reduce((sum, row) => sum + rowHeight(row, milestonesHeight), 0) }} aria-hidden="true">
            <defs>
              <marker id="tl-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M0,0 L8,4 L0,8 z" className="fill-zinc-500" />
              </marker>
            </defs>
            {activeTaskId &&
              timeline.dependencies
                .filter((dep) => dep.predecessorId === activeTaskId || dep.successorId === activeTaskId)
                .map((dep) => {
                  const a = plans.get(dep.predecessorId);
                  const b = plans.get(dep.successorId);
                  const aRange = a && displayed(a);
                  const bRange = b && displayed(b);
                  const ay = rowIndexOf.get(dep.predecessorId);
                  const by = rowIndexOf.get(dep.successorId);
                  if (!aRange || !bRange || ay === undefined || by === undefined) return null;
                  const fromEnd = dep.type === "FS" || dep.type === "FF";
                  const toEnd = dep.type === "FF" || dep.type === "SF";
                  const x1 = fromEnd ? x(aRange.end) + dw : x(aRange.start);
                  const x2 = toEnd ? x(bRange.end) + dw : x(bRange.start);
                  const y1 = ay + ROW_H / 2;
                  const y2 = by + ROW_H / 2;
                  const bend = fromEnd ? x1 + 8 : x1 - 8;
                  return (
                    <path
                      key={dep.id}
                      d={`M${x1},${y1} H${bend} V${y2} H${toEnd ? x2 + 6 : x2 - 2}`}
                      fill="none"
                      className="stroke-zinc-500"
                      strokeWidth={1.2}
                      strokeDasharray={dep.type === "FS" ? undefined : "4 3"}
                      markerEnd="url(#tl-arrow)"
                    />
                  );
                })}
          </svg>

          {rows.map((row) => {
            if (row.kind === "addStep") {
              return (
                <div key={row.key} className="relative flex border-b border-zinc-100" style={{ height: ADD_H }}>
                  <div className={`${leftW} sticky left-0 z-30 flex shrink-0 items-center border-r border-zinc-200 bg-white pr-2`}>
                    <span className={COL.stt} />
                    <form
                      className="flex min-w-0 flex-1 items-center gap-1.5"
                      style={{ paddingLeft: indent(row.depth) }}
                      onSubmit={(event) => {
                        event.preventDefault();
                        createStep(row.parentId);
                      }}
                    >
                      <span className="flex min-w-0 flex-1 items-center gap-1.5 border-l border-zinc-200 pl-2">
                        {creating ? (
                          <span className="tf-spinner h-3.5 w-3.5 shrink-0 text-zinc-400" aria-hidden="true" />
                        ) : (
                          <Plus size={14} className="shrink-0 text-zinc-400" aria-hidden="true" />
                        )}
                        <input
                          autoFocus
                          value={stepDraft}
                          readOnly={creating}
                          onChange={(event) => {
                            setStepDraft(event.target.value);
                            if (stepError) setStepError(null);
                          }}
                          onKeyDown={(event) => {
                            if (event.key === "Escape") setAddingStep(null);
                          }}
                          onBlur={() => {
                            if (!stepDraft.trim() && !creating && !stepError) setAddingStep(null);
                          }}
                          placeholder="Tên bước"
                          aria-label="Tên bước mới"
                          aria-busy={creating}
                          aria-invalid={Boolean(stepError)}
                          className="min-w-0 flex-1 bg-transparent text-[13px] text-zinc-800 outline-none placeholder:text-zinc-400"
                        />
                        {stepError && (
                          <span className="min-w-0 max-w-[60%] shrink truncate text-xs font-medium text-red-600" role="alert" title={stepError}>
                            {stepError}
                          </span>
                        )}
                      </span>
                    </form>
                  </div>
                  <div className="shrink-0" style={{ width: trackWidth }} />
                </div>
              );
            }
            if (row.kind === "add") {
              return (
                <div key={row.key} className="relative flex border-b border-zinc-100" style={{ height: ADD_H }}>
                  <div className={`${leftW} sticky left-0 z-30 flex shrink-0 items-center border-r border-zinc-200 bg-white pr-2`}>
                    <span className={COL.stt} />
                    <form
                      className="flex min-w-0 flex-1 items-center gap-1.5"
                      style={{ paddingLeft: indent(row.depth) }}
                      onSubmit={(event) => {
                        event.preventDefault();
                        createInRow(row.groupId);
                      }}
                    >
                      {creating ? (
                        <span className="tf-spinner h-3.5 w-3.5 shrink-0 text-zinc-400" aria-hidden="true" />
                      ) : (
                        <Plus size={14} className="shrink-0 text-zinc-400" aria-hidden="true" />
                      )}
                      <input
                        autoFocus
                        value={draftTitle}
                        disabled={creating}
                        onChange={(event) => setDraftTitle(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Escape") setAdding(null);
                        }}
                        onBlur={() => {
                          if (!draftTitle.trim() && !creating) setAdding(null);
                        }}
                        placeholder="Tên việc"
                        aria-label="Tên việc mới"
                        aria-busy={creating}
                        className="min-w-0 flex-1 bg-transparent text-sm text-zinc-800 outline-none placeholder:text-zinc-400 disabled:text-zinc-400"
                      />
                    </form>
                  </div>
                  <div className="shrink-0" style={{ width: trackWidth }} />
                </div>
              );
            }
            if (row.kind === "milestones") {
              return (
                <div key={row.key} className="relative flex border-b border-zinc-100" style={{ height: milestonesHeight }}>
                  <div className={`${leftW} sticky left-0 z-30 flex shrink-0 items-center border-r border-zinc-200 bg-white pr-2 text-xs font-semibold text-zinc-500`}>
                    <span className={COL.stt} />
                    <span className="pl-3">Mốc</span>
                  </div>
                  <div className="relative shrink-0" style={{ width: trackWidth }}>
                    {milestoneItems.map(({ milestone, lane, left }) => (
                      <div
                        key={milestone.id}
                        className={`absolute z-10 flex h-5 items-center gap-1 whitespace-nowrap border-l-2 bg-white/85 pl-1.5 pr-1 text-[11px] font-medium text-zinc-700 ${
                          milestone.isEventDay ? "border-brand-500" : "border-zinc-400"
                        }`}
                        style={{ left, top: 6 + lane * 22 }}
                        title={`${milestone.title} · ${formatDayMonth(milestone.onDate)}${milestone.isFixed ? " · cố định" : ""}`}
                      >
                        {milestone.title}
                        {milestone.isEventDay && (
                          <>
                            <span aria-hidden="true" className="text-zinc-400">·</span>
                            <EventCountdown asOf={today} date={milestone.onDate} />
                          </>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              );
            }
            if (row.kind === "group") {
              const top = row.depth === 0;
              return (
                <div key={row.key} className={`group/head relative flex border-b border-zinc-100 ${top ? "bg-zinc-50/60" : "bg-white"}`} style={{ height: top ? ROW_H : SUB_H }}>
                  <div
                    onDragOver={(event) => onRowDragOver(event, row)}
                    onDrop={(event) => onRowDrop(event, row)}
                    className={`${leftW} sticky left-0 z-30 flex shrink-0 items-center border-r border-zinc-200 pr-2 ${
                      top ? "text-sm font-semibold text-zinc-800" : "text-xs font-medium text-zinc-600"
                    } ${
                      dropTarget?.kind === "detach" && dropTarget.rowKey === row.key
                        ? "bg-brand-50 ring-1 ring-inset ring-brand-400"
                        : top
                          ? "bg-zinc-50"
                          : "bg-white"
                    }`}
                  >
                    <span className={`${COL.stt} pl-3 text-xs tabular-nums`}>{row.stt}</span>
                    <span className="flex min-w-0 flex-1 items-center gap-1" style={{ paddingLeft: Math.max(4, indent(row.depth) - 4) }}>
                      <button
                        type="button"
                        onClick={() => toggleGroup(row.group.id)}
                        aria-expanded={!row.collapsed}
                        aria-label={`${row.collapsed ? "Mở rộng" : "Thu gọn"} ${row.group.name}`}
                        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-700"
                      >
                        {row.collapsed ? <ChevronRight size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
                      </button>
                      <span className="truncate">{row.group.name}</span>
                      {row.collapsed && <span className="shrink-0 text-[11px] font-normal text-zinc-400">{row.taskCount}</span>}
                      {top && <AddHere label={row.group.name} onClick={() => startAdding(`add-${row.group.id}`)} />}
                    </span>
                    <span className={COL.pic} />
                    {showStatus && <span className={COL.status} />}
                    {showDates && <span className={`${COL.date} text-xs font-normal text-zinc-500`}>{row.span ? formatDayMonth(row.span[0]) : ""}</span>}
                    {showDates && <span className={`${COL.date} text-xs font-normal text-zinc-500`}>{row.span ? formatDayMonth(row.span[1]) : ""}</span>}
                    {showDates && <span className={`${COL.days} text-right text-xs font-normal text-zinc-500`}>{row.span ? diffDays(row.span[0], row.span[1]) + 1 : ""}</span>}
                  </div>
                  <div className="shrink-0" style={{ width: trackWidth }} />
                </div>
              );
            }
            if (row.kind === "section") {
              return (
                <div key={row.key} className="group/head relative flex border-b border-zinc-100 bg-white" style={{ height: ROW_H }}>
                  <div
                    onDragOver={(event) => onRowDragOver(event, row)}
                    onDrop={(event) => onRowDrop(event, row)}
                    className={`${leftW} sticky left-0 z-30 flex shrink-0 items-center border-r border-zinc-200 pr-2 text-sm font-semibold text-zinc-600 ${
                      dropTarget?.kind === "detach" && dropTarget.rowKey === row.key ? "bg-brand-50 ring-1 ring-inset ring-brand-400" : "bg-white"
                    }`}
                  >
                    <span className={COL.stt} />
                    <span className="flex min-w-0 flex-1 items-center gap-1.5" style={{ paddingLeft: Math.max(4, indent(0) - 4) }}>
                      <button
                        type="button"
                        onClick={() => toggleGroup(row.key)}
                        aria-expanded={!row.collapsed}
                        aria-label={`${row.collapsed ? "Mở rộng" : "Thu gọn"} ${row.label}`}
                        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700"
                      >
                        {row.collapsed ? <ChevronRight size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
                      </button>
                      <span className="truncate">{row.label}</span>
                      <span className="text-xs font-normal text-zinc-400">{row.count}</span>
                      {row.key === "s-unplanned" && <AddHere label={row.label} onClick={() => startAdding("add-none")} />}
                    </span>
                  </div>
                  <div className="shrink-0" style={{ width: trackWidth }} />
                </div>
              );
            }
            const { task, plan } = row;
            const range = displayed(plan);
            const progress = stepProgress.get(task.id);
            const assignee = task.assigneeId ? memberById.get(task.assigneeId) : undefined;
            const due = task.dueDate ? isoToDateVN(task.dueDate) : null;
            const isPending = pending?.taskId === task.id || drag?.taskId === task.id;
            const done = isClosedTaskStatus(task.status);
            const pastDue = Boolean(range && due && range.end > due);
            // W-64: việc cha đỏ ô Kết thúc khi vượt hạn cam kết, có bước mở đang trễ,
            // hoặc ngày cha sửa tay không còn phủ hết các bước có lịch.
            const outOfRange = Boolean(
              row.hasChildren &&
                plan.parentDatesMode === "MANUAL" &&
                range &&
                plan.rollupStartOn &&
                plan.rollupEndOn &&
                (plan.rollupStartOn < range.start || plan.rollupEndOn > range.end),
            );
            const late = row.hasChildren
              ? Boolean(range && (pastDue || row.stepLate || outOfRange))
              : !done && Boolean(range && (pastDue || range.end < today));
            const lateTitle = pastDue && due
              ? `Vượt hạn cam kết ${formatDayMonth(due)}`
              : row.hasChildren
                ? row.stepLate
                  ? "Có bước trễ hạn"
                  : "Có bước nằm ngoài khoảng ngày"
                : "Đã qua ngày kết thúc";
            const canAddStep = !row.sub && plan.canEditPlan && level !== "TASKS" && level !== "STEPS";
            const status = STATUSES.find((item) => item.key === task.status);
            const draggableRow = canReorganize && !row.hasChildren && plan.canEditPlan && movingId === null;
            const isDropParent = dropTarget?.kind === "attach" && dropTarget.parentId === task.id;
            const insertSide = dropTarget?.kind === "insert" && dropTarget.refId === task.id ? dropTarget.side : null;
            const isDragged = rowDrag?.taskId === task.id || movingId === task.id;
            const rowError = moveError?.taskId === task.id ? moveError.message : null;
            return (
              <div
                key={row.key}
                className={`group/row relative flex border-b border-zinc-100 ${justCreated === task.id ? "bg-brand-50/70" : "hover:bg-zinc-50/50"}`}
                style={{ height: ROW_H }}
                onPointerEnter={() => setActiveTaskId(task.id)}
                onPointerLeave={() => setActiveTaskId((current) => (current === task.id && !dragRef.current ? null : current))}
              >
                <div
                  draggable={draggableRow}
                  onDragStart={(event) => {
                    if (!draggableRow) return;
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/plain", task.id);
                    const parentId = parentOf.get(task.id) ?? null;
                    setOpenMenu(null);
                    // Đổi DOM ngay trong dragstart có thể huỷ thao tác kéo trên Chrome.
                    setTimeout(() => setRowDrag({ taskId: task.id, parentId }), 0);
                  }}
                  onDragEnd={endRowDrag}
                  onDragOver={(event) => onRowDragOver(event, row)}
                  onDrop={(event) => onRowDrop(event, row)}
                  className={`${leftW} sticky left-0 z-30 flex shrink-0 items-center border-r border-zinc-200 pr-2 text-xs ${
                    isDropParent
                      ? "bg-brand-50 ring-1 ring-inset ring-brand-400"
                      : justCreated === task.id
                        ? "bg-brand-50"
                        : "bg-white group-hover/row:bg-zinc-50"
                  }`}
                >
                  {draggableRow && (
                    <GripVertical
                      size={12}
                      className="absolute left-0.5 top-1/2 -translate-y-1/2 cursor-grab text-zinc-300 opacity-0 transition-opacity duration-150 group-hover/row:opacity-100 motion-reduce:transition-none"
                      aria-hidden="true"
                    />
                  )}
                  {insertSide && (
                    <span
                      className={`pointer-events-none absolute right-2 z-10 h-0.5 rounded-full bg-brand-500 ${insertSide === "before" ? "-top-px" : "-bottom-px"}`}
                      style={{ left: 40 + indent(row.depth) }}
                      aria-hidden="true"
                    />
                  )}
                  <span className={`${COL.stt} pl-3 tabular-nums text-zinc-400 transition-opacity duration-150 motion-reduce:transition-none ${isDragged ? "opacity-40" : ""}`}>{row.stt}</span>
                  <span
                    className={`min-w-0 flex-1 transition-opacity duration-150 motion-reduce:transition-none ${isDragged ? "opacity-40" : ""}`}
                    style={{ paddingLeft: row.hasChildren && level !== "TASKS" ? Math.max(4, indent(row.depth) - 4) : indent(row.depth) }}
                  >
                    <span className={`flex min-w-0 items-center gap-1.5 ${row.sub ? "border-l border-zinc-200 pl-2" : ""}`}>
                      {row.hasChildren && level !== "TASKS" && (
                        <button
                          type="button"
                          onClick={() => toggleParent(task.id)}
                          aria-expanded={!row.collapsed}
                          aria-label={`${row.collapsed ? "Mở rộng" : "Thu gọn"} các bước của ${task.title}`}
                          className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-700"
                        >
                          {row.collapsed ? <ChevronRight size={12} aria-hidden="true" /> : <ChevronDown size={12} aria-hidden="true" />}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onOpenTask(task.id)}
                        className={`min-w-0 truncate text-left hover:underline ${row.sub ? "text-[13px]" : "text-sm"} ${done ? "text-zinc-400 line-through" : row.sub ? "text-zinc-600" : "text-zinc-800"}`}
                      >
                        {task.title}
                      </button>
                      {progress && (
                        <span className="shrink-0 text-[11px] tabular-nums text-zinc-400" title={row.isShell ? "Tiến độ các bước (tải tính ở việc con)" : "Bước đã xong"}>
                          {progress}
                        </span>
                      )}
                      {rowError && (
                        <span className="min-w-0 shrink truncate text-xs font-medium text-red-600" role="alert" title={rowError}>
                          {rowError}
                        </span>
                      )}
                      {canAddStep && (
                        <button
                          type="button"
                          onClick={() => startAddingStep(task.id)}
                          aria-label={`Thêm bước cho ${task.title}`}
                          title="Thêm bước"
                          className="ml-auto shrink-0 rounded-[6px] p-0.5 text-zinc-400 opacity-0 transition-opacity duration-150 hover:bg-zinc-200/70 hover:text-zinc-800 focus-visible:opacity-100 group-hover/row:opacity-100 motion-reduce:transition-none"
                        >
                          <Plus size={13} aria-hidden="true" />
                        </button>
                      )}
                    </span>
                  </span>
                  <button
                    type="button"
                    data-menu-trigger={`pic-${task.id}`}
                    aria-haspopup="listbox"
                    aria-expanded={openMenu?.id === `pic-${task.id}`}
                    aria-label={`Đổi người phụ trách cho ${task.title}`}
                    onClick={(event) =>
                      toggleDropdown(event, {
                        id: `pic-${task.id}`,
                        value: task.assigneeId ?? "",
                        options: rowPicOptions,
                        minWidth: 216,
                        onSelect: (val) => quickUpdateTask(task.id, { assigneeId: val || null }),
                      })
                    }
                    className={`flex h-7 w-6 shrink-0 items-center gap-1.5 rounded-[6px] text-left transition-colors hover:bg-zinc-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand-400 sm:w-[96px] sm:px-1 ${
                      openMenu?.id === `pic-${task.id}` ? "bg-zinc-100 ring-1 ring-brand-300" : ""
                    }`}
                    title={assignee ? `PIC: ${assignee.user.name} (nhấn để đổi)` : "Chưa giao PIC (nhấn để chọn)"}
                  >
                    {assignee ? (
                      <>
                        <Avatar id={assignee.userId} name={assignee.user.name} avatarUrl={assignee.user.avatarUrl} className="h-5 w-5 shrink-0 text-[9px]" />
                        <span className="hidden truncate text-zinc-700 sm:block">{shortName(assignee.user.name)}</span>
                      </>
                    ) : (
                      <>
                        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-dashed border-zinc-300 text-zinc-300" aria-hidden="true">
                          <UserRound size={11} />
                        </span>
                        <span className="hidden truncate text-zinc-400 sm:block">Chưa giao</span>
                      </>
                    )}
                  </button>
                  {showStatus && (
                    <button
                      type="button"
                      data-menu-trigger={`status-${task.id}`}
                      aria-haspopup="listbox"
                      aria-expanded={openMenu?.id === `status-${task.id}`}
                      aria-label={`Đổi trạng thái cho ${task.title}`}
                      onClick={(event) =>
                        toggleDropdown(event, {
                          id: `status-${task.id}`,
                          value: task.status,
                          options: rowStatusOptions,
                          minWidth: 164,
                          onSelect: (val) => quickUpdateTask(task.id, { status: val }),
                        })
                      }
                      className={`${COL.status} inline-flex h-7 items-center rounded-[6px] px-1 text-left transition-colors hover:bg-zinc-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand-400 ${
                        STATUS_TEXT[task.status] ?? "text-zinc-500"
                      } ${openMenu?.id === `status-${task.id}` ? "bg-zinc-100 ring-1 ring-brand-300" : ""}`}
                      title="Nhấn để đổi trạng thái"
                    >
                      <span className="truncate">{status?.label ?? ""}</span>
                    </button>
                  )}
                  {showDates && <span className={`${COL.date} tabular-nums text-zinc-600`}>{range ? formatDayMonth(range.start) : ""}</span>}
                  {showDates && (
                    <span className={`${COL.date} tabular-nums text-zinc-600`}>
                      {range && (
                        <span className={late ? "-mx-1 rounded-[5px] bg-red-50 px-1 py-0.5 font-semibold text-red-700" : undefined} title={late ? lateTitle : undefined}>
                          {formatDayMonth(range.end)}
                        </span>
                      )}
                    </span>
                  )}
                  {showDates && <span className={`${COL.days} text-right tabular-nums text-zinc-500`}>{range ? diffDays(range.start, range.end) + 1 : ""}</span>}
                </div>
                <div
                  className={`relative shrink-0 ${!range && plan.canEditPlan ? "cursor-cell" : ""}`}
                  style={{ width: trackWidth }}
                  onPointerDown={(event) => onTrackPointerDown(event, plan, Boolean(range))}
                  onPointerMove={(event) => onTrackPointerMove(event, plan, Boolean(range))}
                  onPointerUp={onTrackPointerUp}
                  onPointerLeave={() => {
                    if (!sketchRef.current && hover?.taskId === task.id) setHover(null);
                  }}
                >
                  {!range && hover?.taskId === task.id && (
                    <span
                      className="pointer-events-none absolute top-2 bottom-2 z-10 rounded-[5px] border border-dashed border-brand-500 bg-brand-50/70"
                      style={{ left: x(hover.day) + 1, width: dw - 2 }}
                      aria-hidden="true"
                    />
                  )}
                  {range ? (
                    <button
                      id={`bar-${task.id}`}
                      type="button"
                      onPointerDown={(event) => onBarPointerDown(event, plan, range)}
                      onPointerMove={onBarPointerMove}
                      onPointerUp={() => onBarPointerUp(plan)}
                      onPointerCancel={() => {
                        dragRef.current = null;
                        setDrag(null);
                      }}
                      onFocus={() => setActiveTaskId(task.id)}
                      onBlur={() => setActiveTaskId((current) => (current === task.id ? null : current))}
                      onKeyDown={(event) => onBarKeyDown(event, plan, range)}
                      onClick={(event) => {
                        if (event.detail === 0) onOpenTask(task.id);
                      }}
                      title={`${task.title} · ${formatRange(range.start, range.end)}${row.isShell ? " · Việc cha (vỏ, tải tính ở việc con)" : ""}`}
                      aria-label={`${task.title}, ${formatRange(range.start, range.end)}${due ? `, hạn ${formatDayMonth(due)}` : ""}${row.isShell ? ", việc cha gom việc con" : ""}`}
                      aria-keyshortcuts={plan.canEditPlan ? "ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight Alt+ArrowLeft Alt+ArrowRight" : undefined}
                      className={`absolute top-2.5 bottom-2.5 z-20 touch-none rounded-[5px] outline-none transition-[box-shadow] duration-150 focus-visible:ring-2 focus-visible:ring-brand-700 focus-visible:ring-offset-1 ${
                        row.hasChildren
                          ? done
                            ? "border-[1.5px] border-zinc-300 bg-transparent"
                            : "border-[1.5px] border-brand-500 bg-transparent"
                          : done
                            ? "bg-zinc-300"
                            : "bg-brand-400"
                      } ${plan.canEditPlan ? "cursor-grab active:cursor-grabbing" : "cursor-pointer"} ${isPending ? "opacity-80 ring-2 ring-brand-700" : ""}`}
                      style={{ left: x(range.start) + 1, width: Math.max(dw - 2, (diffDays(range.start, range.end) + 1) * dw - 2) }}
                    >
                      {plan.canEditPlan && <span className="absolute inset-y-0 left-0 w-1.5 cursor-ew-resize" aria-hidden="true" />}
                      {plan.canEditPlan && <span className="absolute inset-y-0 right-0 w-1.5 cursor-ew-resize" aria-hidden="true" />}
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {pending && pendingTask && (
        <div className="border-t border-zinc-200 bg-white px-4 py-3 shadow-[0_-4px_12px_rgba(0,0,0,0.04)] sm:px-6" role="region" aria-label="Xác nhận đổi lịch">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <p className="min-w-0 flex-1 text-sm text-zinc-800">
              <span className="font-semibold">{pendingTask.title}</span>
              <span className="text-zinc-500"> → </span>
              {formatRange(pending.start, pending.end)}
            </p>
            <div className="relative flex shrink-0 gap-2">
              {pending.askParent && (
                <div
                  role="alertdialog"
                  aria-label="Nới khoảng ngày việc cha?"
                  className="tf-popover-enter absolute bottom-full right-0 z-50 mb-2 w-60 rounded-[12px] border border-zinc-200 bg-white p-3 shadow-[0_10px_30px_-8px_rgba(24,24,27,0.16)]"
                >
                  <p className="text-sm font-medium text-zinc-800">Nới khoảng ngày việc cha?</p>
                  <div className="mt-2.5 flex justify-end gap-2">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => confirmPending(false)}
                      className="tf-button-secondary !min-h-8 !px-3 !py-1 text-sm"
                    >
                      Không
                    </button>
                    <button
                      type="button"
                      autoFocus
                      disabled={saving}
                      onClick={() => confirmPending(true)}
                      className="tf-button-primary !min-h-8 !px-3 !py-1 text-sm"
                    >
                      Nới
                    </button>
                  </div>
                </div>
              )}
              <button type="button" onClick={() => setPending(null)} className="tf-button-secondary !min-h-9 !px-3 !py-1.5 text-sm">
                Huỷ
              </button>
              <button
                type="button"
                disabled={saving || pending.conflicts === null || pending.askParent}
                onClick={() => confirmPending()}
                className="tf-button-primary !min-h-9 !px-3 !py-1.5 text-sm"
              >
                Lưu lịch mới
              </button>
            </div>
          </div>
          {pending.error && <p className="mt-1.5 text-xs font-medium text-red-600" role="alert">{pending.error}</p>}
          {pendingConflicts && pendingConflicts.length > 0 && (
            <ul className="mt-2 space-y-1">
              {pendingConflicts.slice(0, 4).map((conflict, index) => (
                <li key={index} className="flex items-start gap-1.5 text-xs text-amber-800">
                  <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
                  {conflict.message}
                </li>
              ))}
              {pendingConflicts.length > 4 && <li className="text-xs text-zinc-500">và {pendingConflicts.length - 4} cảnh báo khác</li>}
            </ul>
          )}
        </div>
      )}

      {templateMode && (
        <TemplateDialog
          projectId={projectId}
          timeline={timeline}
          mode={templateMode}
          onClose={() => setTemplateMode(null)}
          onApplied={(ids) => setJustCreated(ids[0] ?? null)}
        />
      )}

      {structureOpen && (
        <TimelineStructureEditor
          projectId={projectId}
          tasks={visibleTasks}
          dependencyEndpoints={visibleTasks.filter((task) => !parentIds.has(task.id))}
          timeline={timeline}
          initialTab={typeof structureOpen === "string" ? structureOpen : undefined}
          onClose={() => setStructureOpen(false)}
        />
      )}

      {openMenu && <GanttDropdownPopover menu={openMenu} onClose={() => setOpenMenu(null)} />}
    </div>
  );
}

function GanttDropdownPopover({ menu, onClose }: { menu: OpenMenu; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (ref.current?.contains(target)) return;
      if (target?.closest?.(`[data-menu-trigger="${menu.id}"]`)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [menu.id, onClose]);

  const width = Math.max(menu.minWidth ?? 180, Math.round(menu.rect.width));
  const estimatedH = Math.min(264, menu.options.length * 34 + 10);
  const spaceBelow = typeof window !== "undefined" ? window.innerHeight - menu.rect.bottom : 400;
  const openUp = spaceBelow < estimatedH + 12 && menu.rect.top > estimatedH + 12;
  const top = openUp ? Math.max(8, menu.rect.top - estimatedH - 6) : Math.min(window.innerHeight - estimatedH - 8, menu.rect.bottom + 6);
  const left = Math.max(8, Math.min(menu.rect.left, window.innerWidth - width - 8));

  return createPortal(
    <div
      ref={ref}
      role="listbox"
      style={{ top, left, minWidth: width }}
      className="tf-popover-enter fixed z-[90] max-h-[264px] overflow-y-auto rounded-[12px] border border-zinc-200/90 bg-white p-1 shadow-[0_10px_30px_-8px_rgba(24,24,27,0.16)] ring-1 ring-zinc-950/[0.04]"
    >
      {menu.options.map((option) => {
        const selected = option.value === menu.value;
        return (
          <button
            key={option.value || "__empty__"}
            type="button"
            role="option"
            aria-selected={selected}
            onClick={() => {
              menu.onSelect(option.value);
              onClose();
            }}
            className={`flex w-full items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-[13px] transition-colors ${
              selected ? "bg-brand-50/80 font-medium text-brand-900" : "text-zinc-700 hover:bg-zinc-50 hover:text-zinc-950"
            }`}
          >
            {option.leading}
            <span className={`min-w-0 flex-1 truncate ${selected ? "" : option.tone ?? ""}`}>{option.label}</span>
            {selected && <Check size={14} className="shrink-0 text-brand-600" aria-hidden="true" />}
          </button>
        );
      })}
    </div>,
    document.body,
  );
}

function AddHere({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`Thêm việc vào ${label}`}
      title="Thêm việc"
      className="ml-auto shrink-0 rounded-[6px] p-1 text-zinc-400 opacity-60 transition-opacity duration-150 hover:bg-white hover:text-zinc-800 hover:opacity-100 focus-visible:opacity-100 group-hover/head:opacity-100 motion-reduce:transition-none"
    >
      <Plus size={14} aria-hidden="true" />
    </button>
  );
}

function rowHeight(row: Row, milestonesHeight = ROW_H): number {
  if (row.kind === "milestones") return milestonesHeight;
  if (row.kind === "add" || row.kind === "addStep") return ADD_H;
  if (row.kind === "group" && row.depth > 0) return SUB_H;
  return ROW_H;
}

/**
 * W-64: khoảng ngày vẽ trên Gantt. Việc cha AUTO trải theo các bước có lịch;
 * chưa bước nào có lịch hoặc MANUAL thì dùng lịch của chính việc cha.
 */
function baseRange(plan: TaskPlanDTO): { start: ISODate; end: ISODate } | null {
  if (plan.parentDatesMode === "AUTO" && plan.rollupStartOn && plan.rollupEndOn) {
    return { start: plan.rollupStartOn, end: plan.rollupEndOn };
  }
  if (!plan.plannedStartOn || !plan.plannedEndOn) return null;
  return { start: plan.plannedStartOn, end: plan.plannedEndOn };
}

function emptyPlan(task: TaskDTO): TaskPlanDTO {
  return {
    taskId: task.id,
    plannedStartOn: null,
    plannedEndOn: null,
    dueDate: task.dueDate,
    planningVersion: 0,
    groupId: null,
    canEditPlan: false,
    parentDatesMode: null,
    rollupStartOn: null,
    rollupEndOn: null,
  };
}

function WeekLabels({ days, dw }: { days: ISODate[]; dw: number }) {
  const weeks: { key: string; start: number; count: number }[] = [];
  days.forEach((day, index) => {
    const last = weeks[weeks.length - 1];
    if (last && isoWeekday(day) !== 1) last.count++;
    else weeks.push({ key: day, start: index, count: 1 });
  });
  return (
    <div className="absolute inset-x-0 top-0 h-5">
      {weeks.map((week) => (
        <div
          key={week.key}
          className="absolute top-0 flex h-5 items-center border-l border-zinc-200 pl-1.5 text-[11px] font-semibold tabular-nums text-zinc-600"
          style={{ left: week.start * dw, width: week.count * dw }}
        >
          <span className="truncate">{formatDayMonth(week.key)}/{week.key.slice(0, 4)}</span>
        </div>
      ))}
    </div>
  );
}

function MonthLabels({ days, dw }: { days: ISODate[]; dw: number }) {
  const months: { key: string; start: number; count: number }[] = [];
  days.forEach((day, index) => {
    const key = day.slice(0, 7);
    const last = months[months.length - 1];
    if (last?.key === key) last.count++;
    else months.push({ key, start: index, count: 1 });
  });
  return (
    <div className="absolute inset-x-0 top-0 h-5">
      {months.map((month) => (
        <Fragment key={month.key}>
          <div
            className="absolute top-0 flex h-5 items-center border-l border-zinc-200 pl-1.5 text-[11px] font-semibold text-zinc-600"
            style={{ left: month.start * dw, width: month.count * dw }}
          >
            <span className="sticky left-[calc(var(--tl-left)+6px)] truncate">
              Tháng {Number(month.key.slice(5))}/{month.key.slice(0, 4)}
            </span>
          </div>
        </Fragment>
      ))}
    </div>
  );
}
