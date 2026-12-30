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
  type ReactNode,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { flushSync } from "react-dom";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  GripVertical,
  Plus,
  RefreshCw,
  Settings2,
  UserRound,
} from "lucide-react";
import Avatar from "@/components/Avatar";
import { useInteraction } from "@/components/InteractionProvider";
import { addSubtaskAction, previewTaskPlanAction, reorderStepsAction, saveTaskPlanAction, setStepParentAction } from "@/app/actions/workloadTimeline";
import { createTask } from "@/app/actions/tasks";
import { isClosedTaskStatus, taskStatusLabel, taskExecutionPartyLabel, TASK_CANCELLED, type MemberDTO, type TaskDTO } from "@/lib/types";
import type {
  ISODate,
  ProjectTimelineDTO,
  TaskPlanDTO,
  TimelineConflictDTO,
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
import SheetImportDialog from "@/components/workload/SheetImportDialog";
import { syncSheetAction } from "@/app/actions/sheetImport";
import EventCountdown from "@/components/workload/EventCountdown";
import { taskStatusChoices } from "@/lib/workload/taskReviewRules";
import { clampLeftWidth, DEFAULT_GANTT_PREFS, LEFT_MAX, LEFT_MIN, readGanttPrefs, writeGanttPrefs, type GanttLevel, type GanttPrefs } from "./ganttPrefs";
import { baseGanttRange, buildGanttRows, taskEndLate, UNASSIGNED_PIC, type GanttRow, type GanttStatusFilter } from "./ganttRows";
import GanttCellMenu from "./GanttCellMenu";
import { openStepsWarning } from "./stepCloseGuard";
import { useQuickTaskEdits, type QuickPatch } from "./useQuickTaskEdits";

type Scale = "week" | "month" | "quarter";
const DAY_WIDTH: Record<Scale, number> = { week: 48, month: 28, quarter: 12 };
const SCALE_LABEL: Record<Scale, string> = { week: "Tuần", month: "Tháng", quarter: "Quý" };
const ROW_H = 40;
const HEADER_H = 48;
const SUB_H = 28;
const ADD_H = 32;

type Draft = { taskId: string; start: ISODate; end: ISODate };
type Pending = Draft & { expectedPlanningVersion: number; expectedTaskUpdatedAt: string; conflicts: TimelineConflictDTO[] | null; error: string | null };

type Row = GanttRow;

/** Chữ trạng thái. Cần làm để xám vì đỏ dành cho ô Kết thúc trễ hạn. */
const STATUS_TEXT: Record<string, string> = {
  TODO: "text-zinc-600",
  IN_PROGRESS: "text-blue-700",
  DONE: "text-emerald-700",
};
const STATUS_DOT: Record<string, string> = {
  IN_PROGRESS: "bg-blue-500",
  WAITING_APPROVAL: "bg-amber-400",
  CHANGES_REQUESTED: "bg-red-500",
  DONE: "bg-emerald-500",
};
const NO_PIC = (
  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-dashed border-zinc-300 text-zinc-400" aria-hidden="true">
    <UserRound size={11} />
  </span>
);


/** Cột bảng bên trái, theo file Master Plan: STT, Công việc, PIC, Trạng thái, Bắt đầu, Kết thúc, Ngày. */
const COL = {
  stt: "hidden w-10 shrink-0 lg:block",
  pic: "w-6 shrink-0 truncate sm:w-[96px]",
  party: "w-[54px] shrink-0 truncate pr-1 sm:w-[84px]",
  status: "hidden w-[84px] shrink-0 truncate lg:block",
  date: "hidden w-[52px] shrink-0 lg:block",
  days: "hidden w-9 shrink-0 lg:block",
};

/** Bảng hẹp thì ẩn cột ngày trước, rồi tới trạng thái và bên thực hiện, để tên việc còn chỗ. */
const HIDE_DATES_BELOW = 480;
const HIDE_STATUS_BELOW = 380;

const indent = (depth: number) => 12 + depth * 12;

/** Tên gọi: chữ cuối của họ tên tiếng Việt. */
type RowDrag = { taskId: string; parentId: string | null };
type DropTarget =
  | { kind: "attach"; parentId: string }
  | { kind: "insert"; parentId: string; refId: string; side: "before" | "after" }
  | { kind: "detach"; rowKey: string };

const LG_QUERY = "(min-width: 1024px)";
function subscribeLg(callback: () => void) {
  const query = globalThis.matchMedia?.(LG_QUERY);
  query?.addEventListener("change", callback);
  return () => query?.removeEventListener("change", callback);
}

function shortName(name: string): string {
  return name.trim().split(/\s+/).pop() ?? name;
}

export default function ProjectTimeline({
  projectId,
  currentUserId,
  reviewEnabled = false,
  tasks: savedTasks,
  members,
  timeline,
  showExecutionParty = false,
  window,
  plans,
  conflicts,
  onPlansChange,
  onOpenTask,
  toolbarStart,
  toolbarEnd,
}: {
  projectId: string;
  currentUserId?: string;
  reviewEnabled?: boolean;
  tasks: TaskDTO[];
  members: MemberDTO[];
  showExecutionParty?: boolean;
  timeline: ProjectTimelineDTO;
  window: { from: ISODate; to: ISODate };
  plans: Map<string, TaskPlanDTO>;
  conflicts: TimelineConflictDTO[];
  onPlansChange: (plan: TaskPlanDTO, conflicts: TimelineConflictDTO[]) => void;
  onOpenTask: (taskId: string) => void;
  /** Gộp vào một thanh công cụ duy nhất: chuyển Kanban/Gantt ở đầu, ngày sự kiện ở cuối. */
  toolbarStart?: ReactNode;
  toolbarEnd?: ReactNode;
}) {
  const router = useRouter();
  const { notify } = useInteraction();
  const [scale, setScale] = useState<Scale>("month");
  const [prefs, setPrefs] = useState<GanttPrefs>(DEFAULT_GANTT_PREFS);
  const [prefsReady, setPrefsReady] = useState(false);
  const [filterPic, setFilterPic] = useState("");
  const [filterStatus, setFilterStatus] = useState<GanttStatusFilter>("ALL");
  const quick = useQuickTaskEdits();
  const resizeRef = useRef<{ x: number; width: number } | null>(null);
  const [addingStep, setAddingStep] = useState<string | null>(null);
  const [stepTitle, setStepTitle] = useState("");
  const [stepError, setStepError] = useState<string | null>(null);
  const [parentRange, setParentRange] = useState(false);
  useEffect(() => {
    const id = globalThis.requestAnimationFrame(() => {
      setPrefs(readGanttPrefs(currentUserId, projectId) ?? DEFAULT_GANTT_PREFS);
      setPrefsReady(true);
    });
    return () => globalThis.cancelAnimationFrame(id);
  }, [currentUserId, projectId]);
  useEffect(() => {
    if (prefsReady) writeGanttPrefs(currentUserId, projectId, prefs);
  }, [currentUserId, projectId, prefs, prefsReady]);
  const [placementRetry, setPlacementRetry] = useState<{ taskId: string; groupId: string } | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [drag, setDrag] = useState<Draft | null>(null);
  const [showIssues, setShowIssues] = useState(false);
  const [structureOpen, setStructureOpen] = useState<StructureTab | boolean>(false);
  const [templateMode, setTemplateMode] = useState<TemplateMode | null>(null);
  const [sheetImportOpen, setSheetImportOpen] = useState(false);
  const [sheetLinked, setSheetLinked] = useState(false);
  const [sheetSyncing, startSheetSync] = useTransition();

  // GS-08: mở Gantt là kiểm tra Master File có đổi không; nút Đồng bộ ép đọc lại.
  function syncSheet(force: boolean) {
    startSheetSync(async () => {
      const result = await syncSheetAction(projectId, force);
      if (!result.ok) {
        setSheetLinked(result.code !== "NOT_FOUND");
        if (force && result.code !== "NOT_FOUND") notify({ message: result.message, tone: "error" });
        return;
      }
      setSheetLinked(true);
      const { createdTaskIds, updatedTasks, renamedGroups, conflicts, missingRows } = result.data;
      const parts = [
        createdTaskIds.length && `${createdTaskIds.length} việc mới`,
        updatedTasks && `${updatedTasks} việc cập nhật`,
        renamedGroups && `${renamedGroups} nhóm đổi tên`,
        conflicts.length && `${conflicts.length} chỗ giữ bản app`,
        missingRows && `${missingRows} dòng không còn trên sheet`,
      ].filter(Boolean);
      if (createdTaskIds.length || updatedTasks || renamedGroups) router.refresh();
      if (parts.length) notify({ message: `Đồng bộ sheet: ${parts.join(", ")}`, tone: conflicts.length || missingRows ? "info" : undefined });
      else if (force) notify("Sheet không có thay đổi mới");
    });
  }

  useEffect(() => {
    if (timeline.canEditStructure) syncSheet(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, timeline.canEditStructure]);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const [justCreated, setJustCreated] = useState<string | null>(null);
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [hover, setHover] = useState<{ taskId: string; day: ISODate } | null>(null);
  const [creating, startCreating] = useTransition();
  const sketchRef = useRef<{ taskId: string; anchor: ISODate; start: ISODate; end: ISODate } | null>(null);
  const [saving, startSaving] = useTransition();
  const scrollerRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ taskId: string; mode: "move" | "start" | "end"; x: number; start: ISODate; end: ISODate; moved: boolean } | null>(null);
  const previewSeq = useRef(0);

  const dw = DAY_WIDTH[scale];
  const days = useMemo(() => eachDay(window.from, window.to), [window.from, window.to]);
  const trackWidth = days.length * dw;
  const today = timeline.asOf;
  const x = (date: ISODate) => diffDays(window.from, date) * dw;

  const applyQuick = quick.apply;
  const tasks = useMemo(() => savedTasks.map(applyQuick), [savedTasks, applyQuick]);
  const visibleTasks = useMemo(() => tasks.filter((task) => task.status !== TASK_CANCELLED), [tasks]);
  const memberById = new Map(members.map((member) => [member.userId, member]));

  const rows = useMemo(() => buildGanttRows({
    tasks, plans, timeline, today, currentUserId, level: prefs.level,
    collapsedParents: new Set(prefs.collapsed), collapsedGroups: new Set(prefs.collapsedGroups),
    pic: filterPic, status: filterStatus, adding, addingStep,
  }), [tasks, plans, timeline, today, currentUserId, prefs.level, prefs.collapsed, prefs.collapsedGroups, filterPic, filterStatus, adding, addingStep]);

  // Mốc gần nhau xếp thành nhiều hàng để tên không đè lên nhau.
  const { milestoneItems, milestonesHeight } = useMemo(() => {
    const laneEnds: number[] = [];
    const items = timeline.milestones
      .filter((milestone) => milestone.onDate >= window.from && milestone.onDate <= window.to)
      .sort((a, b) => a.onDate.localeCompare(b.onDate) || a.title.localeCompare(b.title, "vi"))
      .map((milestone) => {
        const left = diffDays(window.from, milestone.onDate) * dw + dw / 2 - 1;
        const width = Math.max(88, (milestone.title.length + (milestone.isEventDay ? 16 : 0)) * 6.8 + 20);
        const free = laneEnds.findIndex((end) => left >= end + 8);
        const lane = free < 0 ? laneEnds.length : free;
        laneEnds[lane] = left + width;
        return { milestone, lane, left };
      });
    return { milestoneItems: items, milestonesHeight: Math.max(ROW_H, laneEnds.length * 22 + 12) };
  }, [timeline.milestones, window.from, window.to, dw]);

  const rowDrag = useRef<RowDrag | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const [moveError, setMoveError] = useState<{ taskId: string; message: string } | null>(null);
  const [movingId, setMovingId] = useState<string | null>(null);
  const isWide = useSyncExternalStore(subscribeLg, () => Boolean(globalThis.matchMedia?.(LG_QUERY).matches), () => false);
  const canReorganize = isWide && (prefs.level === "ALL" || prefs.level === "MINE");
  const parentOf = useMemo(() => new Map(timeline.taskSteps.map(({ taskId, parentTaskId }) => [taskId, parentTaskId])),
    [timeline.taskSteps]);

  function rowDropTarget(event: ReactDragEvent<HTMLElement>, row: Row): DropTarget | null {
    const dragged = rowDrag.current;
    if (!dragged || !canReorganize) return null;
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
    return dragged.parentId === row.task.id ? null : { kind: "attach", parentId: row.task.id };
  }

  function onRowDragOver(event: ReactDragEvent<HTMLElement>, row: Row) {
    if (!rowDrag.current) return;
    event.stopPropagation();
    const target = rowDropTarget(event, row);
    if (target) event.preventDefault();
    event.dataTransfer.dropEffect = target ? "move" : "none";
    setDropTarget((current) => JSON.stringify(current) === JSON.stringify(target) ? current : target);
  }

  function endRowDrag() {
    rowDrag.current = null;
    setDropTarget(null);
  }

  function onRowDrop(event: ReactDragEvent<HTMLElement>, row: Row) {
    const dragged = rowDrag.current;
    const target = rowDropTarget(event, row);
    endRowDrag();
    if (!dragged || !target) return;
    event.preventDefault();
    event.stopPropagation();
    void applyRowMove(dragged, target);
  }

  async function applyRowMove(dragged: RowDrag, target: DropTarget) {
    const parentId = target.kind === "detach" ? null : target.parentId;
    let ordered: string[] | null = null;
    if (target.kind === "insert") {
      const current = tasks.filter((task) => parentOf.get(task.id) === target.parentId)
        .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id)).map(({ id }) => id);
      ordered = current.filter((id) => id !== dragged.taskId);
      const index = ordered.indexOf(target.refId);
      if (index < 0) return;
      ordered.splice(index + (target.side === "after" ? 1 : 0), 0, dragged.taskId);
      if (parentId === dragged.parentId && ordered.every((id, i) => id === current[i])) return;
    }
    setMovingId(dragged.taskId);
    setMoveError(null);
    try {
      if (dragged.parentId !== parentId) {
        const result = await setStepParentAction(projectId, dragged.taskId, parentId);
        if (!result.ok) {
          setMoveError({ taskId: dragged.taskId, message: result.blockers?.join(", ") || result.message });
          return;
        }
      }
      if (parentId && ordered) {
        const result = await reorderStepsAction(projectId, parentId, ordered);
        if (!result.ok) {
          setMoveError({ taskId: dragged.taskId, message: result.message });
          return;
        }
      }
      if (parentId) setPrefs((prev) => ({ ...prev, collapsed: prev.collapsed.filter((id) => id !== parentId) }));
      setJustCreated(dragged.taskId);
    } catch {
      setMoveError({ taskId: dragged.taskId, message: "Chưa chuyển được, thử lại" });
    } finally {
      setMovingId(null);
      router.refresh();
    }
  }

  function addStep(parentId: string) {
    const title = stepTitle.trim();
    if (!title || creating) return;
    setStepError(null);
    startCreating(async () => {
      const result = await addSubtaskAction(projectId, parentId, title);
      if (!result.ok) {
        setStepError(result.blockers?.length ? result.blockers.join(", ") : result.message);
        return;
      }
      setStepTitle("");
      router.refresh();
    });
  }

  const stepProgress = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of timeline.taskSteps) {
      const total = item.stepTotal;
      if (total) map.set(item.taskId, `${item.stepDone}/${total}`);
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
    return baseGanttRange(plan);
  }

  function stage(draft: Draft) {
    setParentRange(false);
    const plan = plans.get(draft.taskId);
    if (!plan) return;
    if (plan.plannedStartOn === draft.start && plan.plannedEndOn === draft.end) {
      setPending(null);
      return;
    }
    const seq = ++previewSeq.current;
    setPending({ ...draft, expectedPlanningVersion: plan.planningVersion, expectedTaskUpdatedAt: plan.taskUpdatedAt, conflicts: null, error: null });
    previewTaskPlanAction({
      taskId: draft.taskId,
      expectedPlanningVersion: plan.planningVersion,
      expectedTaskUpdatedAt: plan.taskUpdatedAt,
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

  function confirmPending(extendParent?: boolean) {
    if (!pending) return;
    if (pending.error) return;
    startSaving(async () => {
      const result = await saveTaskPlanAction(projectId, {
        taskId: pending.taskId,
        expectedPlanningVersion: pending.expectedPlanningVersion,
        expectedTaskUpdatedAt: pending.expectedTaskUpdatedAt,
        plannedStartOn: pending.start,
        plannedEndOn: pending.end,
        ...(extendParent === undefined ? {} : { extendParent }),
      });
      if (!result.ok) {
        if (result.code === "PARENT_RANGE") { setParentRange(true); return; }
        setPending((current) => (current ? { ...current, error: result.message } : current));
        if (result.code === "STALE") router.refresh();
        return;
      }
      onPlansChange(result.data.plan, result.data.conflicts);
      setParentRange(false);
      setPending(null);
      notify("Đã lưu lịch mới");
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
      if (groupId && result.taskUpdatedAt) {
        const placed = await saveTaskPlanAction(projectId, { taskId: result.taskId, expectedPlanningVersion: 0, expectedTaskUpdatedAt: result.taskUpdatedAt, plannedStartOn: null, plannedEndOn: null, groupId });
        if (!placed.ok) {
          setPlacementRetry({ taskId: result.taskId, groupId });
          notify({ message: `Đã tạo việc, chưa xếp được vào nhóm: ${placed.message}`, tone: "error" });
        }
      }
      setDraftTitle("");
      setJustCreated(result.taskId);
      router.refresh();
    });
  }

  function retryGroupPlacement() {
    if (!placementRetry) return;
    const stored = plans.get(placementRetry.taskId);
    if (!stored?.canEditPlan) return;
    const groupId = placementRetry.groupId;
    startCreating(async () => {
      if (stored.groupId === groupId) {
        setPlacementRetry(null);
        return;
      }
      const result = await saveTaskPlanAction(projectId, {
        taskId: stored.taskId, expectedPlanningVersion: stored.planningVersion,
        expectedTaskUpdatedAt: stored.taskUpdatedAt, plannedStartOn: stored.plannedStartOn,
        plannedEndOn: stored.plannedEndOn, groupId,
      });
      if (!result.ok) {
        notify({ message: result.message, tone: "error" });
        router.refresh();
        return;
      }
      onPlansChange(result.data.plan, result.data.conflicts);
      setPlacementRetry(null);
      notify("Đã xếp việc vào nhóm");
    });
  }

  function toggleGroup(key: string) {
    setPrefs((prev) => ({ ...prev, collapsedGroups: prev.collapsedGroups.includes(key)
      ? prev.collapsedGroups.filter((id) => id !== key) : [...prev.collapsedGroups, key] }));
  }

  function clearFilters() {
    setFilterPic("");
    setFilterStatus("ALL");
  }

  function quickUpdate(task: TaskDTO, patch: QuickPatch) {
    const steps = timeline.taskSteps.find((item) => item.taskId === task.id);
    const warning = patch.status && steps && openStepsWarning({
      fromStatus: task.status, toStatus: patch.status, done: steps.stepDone, total: steps.stepTotal,
    });
    if (warning && !globalThis.confirm(warning)) return;
    void quick.save(task, patch);
  }

  function setLeftWidth(width: number) {
    setPrefs((prev) => ({ ...prev, leftWidth: clampLeftWidth(width) }));
  }

  function onResizePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    resizeRef.current = { x: event.clientX, width: event.currentTarget.parentElement!.getBoundingClientRect().width };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onResizePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (resizeRef.current) setLeftWidth(resizeRef.current.width + event.clientX - resizeRef.current.x);
  }

  function onResizeKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    setLeftWidth(event.currentTarget.parentElement!.getBoundingClientRect().width + (event.key === "ArrowLeft" ? -20 : 20));
  }

  function startAdding(key: string) {
    setAddMenuOpen(false);
    // Ô nhập nằm trong giai đoạn: mở giai đoạn và bỏ lọc để ô và việc vừa tạo không bị ẩn.
    const group = key === "add-none" ? "s-unplanned" : key.slice("add-".length);
    setPrefs((prev) => ({ ...prev, collapsedGroups: prev.collapsedGroups.filter((id) => id !== group) }));
    clearFilters();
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

  /** Mở mọi thứ đang che một việc: bộ lọc, cấp, giai đoạn, việc cha. */
  function revealTask(taskId: string) {
    const parentId = parentOf.get(taskId);
    const hiding = new Set(["s-ungrouped", "s-unplanned"]);
    let groupId = plans.get(parentId ?? taskId)?.groupId ?? null;
    while (groupId && !hiding.has(groupId)) {
      hiding.add(groupId);
      groupId = timeline.groups.find((group) => group.id === groupId)?.parentId ?? null;
    }
    flushSync(() => {
      clearFilters();
      setPrefs((prev) => ({ ...prev, level: "ALL", collapsed: prev.collapsed.filter((id) => id !== parentId),
        collapsedGroups: prev.collapsedGroups.filter((id) => !hiding.has(id)) }));
    });
    const bar = document.getElementById(`bar-${taskId}`);
    bar?.scrollIntoView({ block: "center", inline: "center" });
    bar?.focus({ preventScroll: true });
  }

  function focusTask(taskId: string) {
    if (!rowIndexOf.has(taskId)) {
      revealTask(taskId);
      return;
    }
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
  const columnsWidth = prefs.leftWidth === null ? Infinity : prefs.leftWidth - (showExecutionParty ? 84 : 0);
  const showDates = columnsWidth >= HIDE_DATES_BELOW;
  const showStatus = columnsWidth >= HIDE_STATUS_BELOW;
  const partyCol = `${COL.party} ${showStatus ? "" : "lg:hidden"}`;
  const picOptions = [
    { value: "", label: "Chưa giao", leading: NO_PIC },
    ...members.map((member) => ({
      value: member.userId, label: member.user.name,
      leading: <Avatar id={member.userId} name={member.user.name} avatarUrl={member.user.avatarUrl} className="h-5 w-5 shrink-0 text-[9px]" />,
    })),
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-white">
      <div className="flex flex-wrap items-center gap-2 border-b border-zinc-200 px-4 py-2 sm:px-6">
        {toolbarStart}
        <select aria-label="Cấp công việc" value={prefs.level} onChange={(event) =>
          setPrefs((current) => ({ ...current, level: event.target.value as GanttLevel }))}
          className="tf-field !min-h-8 !w-auto !py-1 text-xs">
          <option value="ALL">Tất cả</option>
          <option value="TASKS">Chỉ việc</option>
          <option value="STEPS">Chỉ bước</option>
          <option value="MINE">Việc của tôi</option>
        </select>
        <select aria-label="Lọc theo người phụ trách" value={filterPic} onChange={(event) => setFilterPic(event.target.value)}
          className={`tf-field !min-h-8 !w-auto !py-1 max-w-[160px] text-xs ${filterPic ? "!border-brand-400 !bg-brand-50" : ""}`}>
          <option value="">Tất cả PIC</option>
          <option value={UNASSIGNED_PIC}>Chưa giao</option>
          {members.map((member) => <option key={member.userId} value={member.userId}>{member.user.name}</option>)}
        </select>
        <select aria-label="Lọc theo trạng thái" value={filterStatus} onChange={(event) => setFilterStatus(event.target.value as GanttStatusFilter)}
          className={`tf-field !min-h-8 !w-auto !py-1 text-xs ${filterStatus !== "ALL" ? "!border-brand-400 !bg-brand-50" : ""}`}>
          <option value="ALL">Tất cả trạng thái</option>
          <option value="OPEN">Chưa xong</option>
          <option value="LATE">Trễ hạn</option>
        </select>
        {(filterPic || filterStatus !== "ALL") && (
          <button type="button" onClick={clearFilters} className="rounded-[8px] px-2 py-1.5 text-xs font-medium text-zinc-600 hover:bg-zinc-100">Xoá lọc</button>
        )}
        {(prefs.level === "ALL" || prefs.level === "MINE") && timeline.taskSteps.some((item) => item.stepTotal > 0) && (
          <div className="flex items-center gap-1">
            <button type="button" onClick={() => setPrefs((prev) => ({ ...prev, collapsed: [] }))}
              className="rounded-[8px] px-2 py-1.5 text-xs font-medium text-zinc-600 hover:bg-zinc-100">Mở hết</button>
            <button type="button" onClick={() => setPrefs((prev) => ({
              ...prev, collapsed: [...new Set(timeline.taskSteps.flatMap(({ parentTaskId }) => parentTaskId ? [parentTaskId] : []))],
            }))} className="rounded-[8px] px-2 py-1.5 text-xs font-medium text-zinc-600 hover:bg-zinc-100">Thu hết</button>
          </div>
        )}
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
                  { label: "Từ Google Sheet", onSelect: () => { setAddMenuOpen(false); setSheetImportOpen(true); }, show: timeline.canEditStructure },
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
          {sheetLinked && (
            <button
              type="button"
              onClick={() => syncSheet(true)}
              disabled={sheetSyncing}
              className="tf-icon-button"
              aria-label="Đồng bộ Google Sheet"
              title="Đồng bộ Google Sheet"
            >
              <RefreshCw size={16} aria-hidden="true" className={sheetSyncing ? "motion-safe:animate-spin" : undefined} />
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

      <div ref={scrollerRef} className={`tf-timeline ${showExecutionParty ? "tf-timeline-party" : ""} relative min-h-0 flex-1 overflow-auto overscroll-contain`} data-testid="project-timeline"
        style={prefs.leftWidth === null ? undefined : { "--tl-left-lg": `min(${prefs.leftWidth}px, 62vw)` } as CSSProperties}
        onDragOver={() => { if (dropTarget) setDropTarget(null); }}>
        <div className="relative" style={{ width: `calc(${trackWidth}px + var(--tl-left))` }}>
          {/* Đầu bảng: cột bên trái và lịch theo tuần */}
          <div className="sticky top-0 z-40 flex border-b border-zinc-200 bg-white" style={{ height: HEADER_H }}>
            <div className={`${leftW} sticky left-0 z-10 flex shrink-0 items-end border-r border-zinc-200 bg-white pb-2 pr-2 text-[11px] font-semibold text-zinc-500`}>
              <span className={`${COL.stt} pl-3`}>STT</span>
              <span className="min-w-0 flex-1 pl-3">Công việc</span>
              <span className={COL.pic}>PIC</span>
              {showExecutionParty && <span className={partyCol}>Bên</span>}
              {showStatus && <span className={COL.status}>Trạng thái</span>}
              {showDates && <>
                <span className={COL.date}>Bắt đầu</span>
                <span className={COL.date}>Kết thúc</span>
                <span className={`${COL.days} text-right`}>Ngày</span>
              </>}
              <div role="separator" aria-orientation="vertical" aria-label="Độ rộng bảng công việc" tabIndex={0}
                aria-valuemin={LEFT_MIN} aria-valuemax={LEFT_MAX} aria-valuenow={prefs.leftWidth ?? (showExecutionParty ? 684 : 600)}
                title="Kéo để đổi độ rộng, nhấp đúp để đặt lại"
                onPointerDown={onResizePointerDown} onPointerMove={onResizePointerMove}
                onPointerUp={() => { resizeRef.current = null; }} onPointerCancel={() => { resizeRef.current = null; }}
                onDoubleClick={() => setPrefs((prev) => ({ ...prev, leftWidth: null }))} onKeyDown={onResizeKeyDown}
                className="group/resize absolute inset-y-0 -right-1 hidden w-2 cursor-col-resize touch-none justify-center outline-none lg:flex">
                <span className="h-full w-0.5 transition-colors group-hover/resize:bg-brand-400 group-focus-visible/resize:bg-brand-500" />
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
                    <form className="flex min-w-0 flex-1 items-center gap-2" style={{ paddingLeft: indent(row.depth) }}
                      onSubmit={(event) => { event.preventDefault(); addStep(row.parentId); }}>
                      <input autoFocus aria-label="Tên bước mới" value={stepTitle} onChange={(event) => setStepTitle(event.target.value)}
                        onKeyDown={(event) => { if (event.key === "Escape") setAddingStep(null); }}
                        placeholder="Thêm bước" className="min-w-0 flex-1 bg-transparent text-sm text-zinc-800 outline-none" />
                      {stepError && <span role="alert" className="text-xs text-red-600">{stepError}</span>}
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
                          style={{ left, top: 10 + lane * 22 }}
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
                  <div onDragOver={(event) => onRowDragOver(event, row)} onDrop={(event) => onRowDrop(event, row)}
                    className={`${leftW} sticky left-0 z-30 flex shrink-0 items-center border-r border-zinc-200 pr-2 ${
                      top ? "text-sm font-semibold text-zinc-800" : "text-xs font-medium text-zinc-600"
                    } ${dropTarget?.kind === "detach" && dropTarget.rowKey === row.key
                      ? "bg-brand-50 ring-1 ring-inset ring-brand-400" : top ? "bg-zinc-50" : "bg-white"}`}
                  >
                    <span className={`${COL.stt} pl-3 text-xs tabular-nums`}>{row.stt}</span>
                    <span className="flex min-w-0 flex-1 items-center gap-1" style={{ paddingLeft: indent(row.depth) - 8 }}>
                      <GroupToggle name={row.group.name} collapsed={row.collapsed} onClick={() => toggleGroup(row.group.id)} />
                      <span className="truncate">{row.group.name}</span>
                      {row.collapsed && <span className="shrink-0 text-[11px] font-normal text-zinc-500">{row.taskCount}</span>}
                      {top && <AddHere label={row.group.name} onClick={() => startAdding(`add-${row.group.id}`)} />}
                    </span>
                    <span className={COL.pic} />
                    {showExecutionParty && <span className={partyCol} />}
                    {showStatus && <span className={COL.status} />}
                    {showDates && <>
                      <span className={`${COL.date} text-xs font-normal text-zinc-500`}>{row.span ? formatDayMonth(row.span[0]) : ""}</span>
                      <span className={`${COL.date} text-xs font-normal text-zinc-500`}>{row.span ? formatDayMonth(row.span[1]) : ""}</span>
                      <span className={`${COL.days} text-right text-xs font-normal text-zinc-500`}>{row.span ? diffDays(row.span[0], row.span[1]) + 1 : ""}</span>
                    </>}
                  </div>
                  <div className="shrink-0" style={{ width: trackWidth }} />
                </div>
              );
            }
            if (row.kind === "section") {
              return (
                <div key={row.key} className="group/head relative flex border-b border-zinc-100 bg-white" style={{ height: ROW_H }}>
                  <div onDragOver={(event) => onRowDragOver(event, row)} onDrop={(event) => onRowDrop(event, row)}
                    className={`${leftW} sticky left-0 z-30 flex shrink-0 items-center border-r border-zinc-200 pr-2 text-sm font-semibold text-zinc-600 ${
                      dropTarget?.kind === "detach" && dropTarget.rowKey === row.key ? "bg-brand-50 ring-1 ring-inset ring-brand-400" : "bg-white"
                    }`}>
                    <span className={COL.stt} />
                    <span className="flex min-w-0 flex-1 items-center gap-1" style={{ paddingLeft: indent(0) - 8 }}>
                      <GroupToggle name={row.label} collapsed={row.collapsed} onClick={() => toggleGroup(row.key)} />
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
            const late = row.hasChildren ? Boolean(row.stepLate) : taskEndLate(task, range?.end, today);
            const outside = plan.parentDatesMode === "MANUAL" && range && plan.rollupStartOn && plan.rollupEndOn &&
              (plan.rollupStartOn < range.start || plan.rollupEndOn > range.end);
            const lateTitle = pastDue && due ? `Vượt hạn cam kết ${formatDayMonth(due)}` : row.hasChildren
              ? outside ? "Có bước nằm ngoài khoảng ngày" : "Có bước trễ hạn"
              : "Đã qua ngày kết thúc";
            const status = taskStatusLabel(task.status);
            const locked = task.status === TASK_CANCELLED;
            const quickSaving = quick.isSaving(task);
            const party = plan.executionParty ?? task.executionParty ?? "COMPANY";
            const partyLabel = taskExecutionPartyLabel(party);
            const external = party !== "COMPANY";
            const draggableRow = canReorganize && !row.hasChildren && plan.canEditPlan && movingId === null;
            const isDropParent = dropTarget?.kind === "attach" && dropTarget.parentId === task.id;
            const insertSide = dropTarget?.kind === "insert" && dropTarget.refId === task.id ? dropTarget.side : null;
            const rowError = moveError?.taskId === task.id ? moveError.message : null;
            return (
              <div
                key={row.key}
                className={`group/row relative flex border-b border-zinc-100 ${justCreated === task.id ? "bg-brand-50/70" : "hover:bg-zinc-50/50"}`}
                style={{ height: ROW_H }}
                onPointerEnter={() => setActiveTaskId(task.id)}
                onPointerLeave={() => setActiveTaskId((current) => (current === task.id && !dragRef.current ? null : current))}
              >
                <div draggable={draggableRow}
                  onDragStart={(event) => {
                    if (!draggableRow) return;
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/plain", task.id);
                    rowDrag.current = { taskId: task.id, parentId: parentOf.get(task.id) ?? null };
                  }}
                  onDragEnd={endRowDrag} onDragOver={(event) => onRowDragOver(event, row)} onDrop={(event) => onRowDrop(event, row)}
                  className={`${leftW} sticky left-0 z-30 flex shrink-0 items-center border-r border-zinc-200 pr-2 text-xs ${
                    isDropParent ? "bg-brand-50 ring-1 ring-inset ring-brand-400" :
                      justCreated === task.id ? "bg-brand-50" : "bg-white group-hover/row:bg-zinc-50"
                  } ${movingId === task.id ? "opacity-40" : ""}`}>
                  {draggableRow && <GripVertical size={12} aria-hidden="true"
                    className="absolute left-0.5 top-1/2 -translate-y-1/2 cursor-grab text-zinc-300 opacity-0 transition-opacity duration-150 group-hover/row:opacity-100 motion-reduce:transition-none" />}
                  {insertSide && <span aria-hidden="true" style={{ left: 40 + indent(row.depth) }}
                    className={`pointer-events-none absolute right-2 z-10 h-0.5 rounded-full bg-brand-500 ${insertSide === "before" ? "-top-px" : "-bottom-px"}`} />}
                  <span className={`${COL.stt} pl-2 tabular-nums text-zinc-500`}>{row.stt}</span>
                  <span className="min-w-0 flex-1" style={{ paddingLeft: indent(row.depth) }}>
                    <span className="flex min-w-0 items-center gap-1.5">
                      {row.hasChildren && prefs.level !== "TASKS" && (
                        <button type="button" aria-label={row.collapsed ? "Mở các bước" : "Thu các bước"} aria-expanded={!row.collapsed}
                          className="shrink-0 rounded px-1 text-zinc-500 hover:bg-zinc-100"
                          onClick={() => setPrefs((prev) => ({ ...prev, collapsed: row.collapsed
                            ? prev.collapsed.filter((id) => id !== task.id) : [...prev.collapsed, task.id] }))}>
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
                      {rowError && <span role="alert" title={rowError} className="min-w-0 shrink truncate text-xs font-medium text-red-600">{rowError}</span>}
                      {!row.sub && plan.canEditPlan && prefs.level !== "TASKS" && prefs.level !== "STEPS" && (
                        <button type="button" aria-label={`Thêm bước cho ${task.title}`}
                          className="shrink-0 rounded p-0.5 text-zinc-500 opacity-0 hover:bg-zinc-100 group-hover/row:opacity-100 focus-visible:opacity-100"
                          onClick={() => {
                            setPrefs((prev) => ({ ...prev, collapsed: prev.collapsed.filter((id) => id !== task.id) }));
                            setAddingStep(task.id); setStepTitle(""); setStepError(null);
                          }}>
                          <Plus size={13} aria-hidden="true" />
                        </button>
                      )}
                      {progress && (
                        <span className="shrink-0 text-[11px] tabular-nums text-zinc-400" title="Bước đã xong">
                          {progress}
                        </span>
                      )}
                    </span>
                  </span>
                  <GanttCellMenu label={`Đổi người phụ trách cho ${task.title}`} title={assignee?.user.name ?? "Chưa giao"}
                    value={task.assigneeId ?? ""} options={picOptions} minWidth={216} disabled={locked || quickSaving}
                    onSelect={(value) => quickUpdate(task, { assigneeId: value || null })}
                    className="flex h-7 w-6 shrink-0 items-center gap-1.5 sm:w-[96px]">
                    {assignee ? (
                      <>
                        <Avatar id={assignee.userId} name={assignee.user.name} avatarUrl={assignee.user.avatarUrl} className="h-5 w-5 shrink-0 text-[9px]" />
                        <span className="hidden truncate text-zinc-700 sm:block">{shortName(assignee.user.name)}</span>
                      </>
                    ) : (
                      <>{NO_PIC}<span className="hidden truncate text-zinc-500 sm:block">Chưa giao</span></>
                    )}
                  </GanttCellMenu>
                  {showExecutionParty && <span className={partyCol} title={partyLabel}>{partyLabel}</span>}
                  {showStatus && (
                    <GanttCellMenu label={`Đổi trạng thái cho ${task.title}`} title={status} value={task.status} minWidth={164}
                      options={taskStatusChoices(task, currentUserId ?? "", reviewEnabled).map(({ key, label }) => ({
                        value: key, label,
                        leading: <span className={`h-2 w-2 shrink-0 rounded-full ${STATUS_DOT[key] ?? "bg-zinc-300"}`} aria-hidden="true" />,
                      }))}
                      disabled={locked || quickSaving} onSelect={(value) => quickUpdate(task, { status: value })}
                      className={`${COL.status} h-7 ${STATUS_TEXT[task.status] ?? "text-zinc-500"}`}>
                      {status}
                    </GanttCellMenu>
                  )}
                  {showDates && <>
                  <span className={`${COL.date} tabular-nums text-zinc-600`}>{range ? formatDayMonth(range.start) : ""}</span>
                  <span className={`${COL.date} tabular-nums text-zinc-600`}>
                    {range && (
                      <span className={late ? "-mx-1 rounded-[5px] bg-red-50 px-1 py-0.5 font-semibold text-red-700" : undefined} title={late ? lateTitle : undefined}>
                        {formatDayMonth(range.end)}
                      </span>
                    )}
                  </span>
                  <span className={`${COL.days} text-right tabular-nums text-zinc-500`}>{range ? diffDays(range.start, range.end) + 1 : ""}</span>
                  </>}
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
                      data-execution-party={party}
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
                      title={`${task.title} · ${formatRange(range.start, range.end)}`}
                      aria-label={`${task.title}, ${formatRange(range.start, range.end)}${due ? `, hạn ${formatDayMonth(due)}` : ""}`}
                      aria-keyshortcuts={plan.canEditPlan ? "ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight Alt+ArrowLeft Alt+ArrowRight" : undefined}
                      className={`absolute top-2.5 bottom-2.5 z-20 touch-none rounded-[5px] outline-none transition-[box-shadow] duration-150 focus-visible:ring-2 focus-visible:ring-brand-700 focus-visible:ring-offset-1 ${
                        row.hasChildren ? "border-[1.5px] border-brand-500 bg-transparent" : external
                          ? (done ? "border-2 border-zinc-300 bg-transparent" : "border-2 border-brand-400 bg-transparent")
                          : (done ? "bg-zinc-300" : "bg-brand-400")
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

      {placementRetry && (
        <div className="flex items-center justify-end gap-2 px-3 py-2">
          <button type="button" disabled={creating || !plans.get(placementRetry.taskId)?.canEditPlan}
            onClick={retryGroupPlacement} className="tf-button-secondary !min-h-8 text-xs">Thử xếp việc vào nhóm</button>
          <button type="button" onClick={() => setPlacementRetry(null)} className="text-xs text-zinc-600">Bỏ qua</button>
        </div>
      )}
      {pending && pendingTask && (
        <div className="border-t border-zinc-200 bg-white px-4 py-3 shadow-[0_-4px_12px_rgba(0,0,0,0.04)] sm:px-6" role="region" aria-label="Xác nhận đổi lịch">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <p className="min-w-0 flex-1 text-sm text-zinc-800">
              <span className="font-semibold">{pendingTask.title}</span>
              <span className="text-zinc-500"> → </span>
              {formatRange(pending.start, pending.end)}
            </p>
            <div className="flex shrink-0 gap-2">
              <button type="button" onClick={() => setPending(null)} className="tf-button-secondary !min-h-9 !px-3 !py-1.5 text-sm">
                Huỷ
              </button>
              <button
                type="button"
                disabled={saving || pending.conflicts === null || !!pending.error}
                onClick={() => confirmPending()}
                className="tf-button-primary !min-h-9 !px-3 !py-1.5 text-sm"
              >
                Lưu lịch mới
              </button>
            </div>
          </div>
          {parentRange && (
            <div role="alertdialog" aria-label="Nới khoảng ngày việc cha?" className="mt-2 flex flex-wrap items-center justify-end gap-2">
              <span className="text-sm font-medium text-zinc-800">Nới khoảng ngày việc cha?</span>
              <button type="button" disabled={saving} className="tf-button-secondary" onClick={() => confirmPending(false)}>Không</button>
              <button type="button" disabled={saving} className="tf-button-primary" onClick={() => confirmPending(true)}>Nới</button>
            </div>
          )}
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

      {sheetImportOpen && (
        <SheetImportDialog
          projectId={projectId}
          onClose={() => setSheetImportOpen(false)}
          onImported={(ids) => { setJustCreated(ids[0] ?? null); setSheetLinked(true); }}
        />
      )}

      {structureOpen && (
        <TimelineStructureEditor
          projectId={projectId}
          tasks={visibleTasks}
          timeline={timeline}
          initialTab={typeof structureOpen === "string" ? structureOpen : undefined}
          onClose={() => setStructureOpen(false)}
        />
      )}
    </div>
  );
}

function GroupToggle({ name, collapsed, onClick }: { name: string; collapsed: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-expanded={!collapsed} aria-label={`${collapsed ? "Mở rộng" : "Thu gọn"} ${name}`}
      className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-800">
      {collapsed ? <ChevronRight size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
    </button>
  );
}

function AddHere({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`Thêm việc vào ${label}`}
      title="Thêm việc"
      className="ml-auto shrink-0 rounded-[6px] p-1 text-zinc-400 opacity-0 transition-opacity duration-150 hover:bg-white hover:text-zinc-800 focus-visible:opacity-100 group-hover/head:opacity-100 motion-reduce:transition-none"
    >
      <Plus size={14} aria-hidden="true" />
    </button>
  );
}

function rowHeight(row: Row, milestonesHeight: number): number {
  if (row.kind === "milestones") return milestonesHeight;
  if (row.kind === "add" || row.kind === "addStep") return ADD_H;
  if (row.kind === "group" && row.depth > 0) return SUB_H;
  return ROW_H;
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
