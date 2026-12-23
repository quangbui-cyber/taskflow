"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { ArrowRight, Lock, Plus, Trash2, X } from "lucide-react";
import {
  deleteDependencyAction,
  deleteGroupAction,
  deleteMilestoneAction,
  saveCalendarAction,
  saveDependencyAction,
  saveGroupAction,
  saveMilestoneAction,
} from "@/app/actions/workloadTimeline";
import { useInteraction } from "@/components/InteractionProvider";
import { DateField } from "@/components/TemporalFields";
import type { TaskDTO } from "@/lib/types";
import {
  DEPENDENCY_LABELS,
  type ActionResult,
  type DependencyType,
  type ISODate,
  type MilestoneDTO,
  type ProjectTimelineDTO,
  type TimelineGroupDTO,
} from "@/lib/workload/stageAContract";
import { formatDayMonth, todayVN } from "@/lib/workload/timelineDates";

export type StructureTab = Tab;
type Tab = "groups" | "milestones" | "dependencies" | "calendar";
const TABS: { key: Tab; label: string }[] = [
  { key: "groups", label: "Giai đoạn" },
  { key: "milestones", label: "Mốc" },
  { key: "dependencies", label: "Phụ thuộc" },
  { key: "calendar", label: "Lịch làm việc" },
];
const WEEKDAYS = [
  { value: 1, label: "T2" },
  { value: 2, label: "T3" },
  { value: 3, label: "T4" },
  { value: 4, label: "T5" },
  { value: 5, label: "T6" },
  { value: 6, label: "T7" },
  { value: 7, label: "CN" },
];

export default function TimelineStructureEditor({
  projectId,
  tasks,
  dependencyEndpoints,
  timeline,
  onClose,
  initialTab,
}: {
  projectId: string;
  tasks: TaskDTO[];
  /** W-64: việc được chọn làm hai đầu phụ thuộc (không gồm việc có bước). Mặc định là `tasks`. */
  dependencyEndpoints?: TaskDTO[];
  timeline: ProjectTimelineDTO;
  onClose: () => void;
  initialTab?: Tab;
}) {
  const { notify } = useInteraction();
  const [tab, setTab] = useState<Tab>(initialTab ?? (timeline.canEditStructure ? "groups" : "calendar"));
  const [busy, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      previous?.focus?.();
    };
  }, [onClose]);

  function run<T>(call: () => Promise<ActionResult<T>>, success: string, after?: () => void) {
    setError(null);
    startTransition(async () => {
      const result = await call();
      if (!result.ok) {
        setError(result.message);
        return;
      }
      notify(success);
      after?.();
    });
  }

  const visibleTabs = TABS.filter((item) => item.key === "calendar" || timeline.canEditStructure);

  return (
    <div className="fixed inset-0 z-[70] flex justify-end bg-zinc-950/20" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="timeline-structure-title"
        className="tf-popover-enter flex h-full w-full max-w-[440px] flex-col bg-white shadow-xl outline-none"
      >
        <header className="flex items-center justify-between border-b border-zinc-200 px-5 py-4">
          <h2 id="timeline-structure-title" className="text-base font-semibold text-zinc-950">Cấu trúc kế hoạch</h2>
          <button type="button" onClick={onClose} className="tf-icon-button" aria-label="Đóng">
            <X size={16} aria-hidden="true" />
          </button>
        </header>
        <nav className="tf-scroll-tabs flex gap-1 border-b border-zinc-200 px-4 py-2" aria-label="Phần cấu trúc">
          {visibleTabs.map((item) => (
            <button
              key={item.key}
              type="button"
              aria-pressed={tab === item.key}
              onClick={() => {
                setTab(item.key);
                setError(null);
              }}
              className={`shrink-0 rounded-[7px] px-3 py-1.5 text-sm font-medium transition-colors ${
                tab === item.key ? "bg-brand-50 text-brand-800" : "text-zinc-500 hover:bg-zinc-50 hover:text-zinc-900"
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4" aria-busy={busy}>
          {error && <p className="mb-3 rounded-[8px] bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{error}</p>}
          {tab === "groups" && <GroupsTab projectId={projectId} groups={timeline.groups} busy={busy} run={run} />}
          {tab === "milestones" && <MilestonesTab projectId={projectId} milestones={timeline.milestones} busy={busy} run={run} />}
          {tab === "dependencies" && <DependenciesTab projectId={projectId} tasks={tasks} endpoints={dependencyEndpoints ?? tasks} timeline={timeline} busy={busy} run={run} />}
          {tab === "calendar" && <CalendarTab projectId={projectId} timeline={timeline} busy={busy} run={run} />}
        </div>
      </div>
    </div>
  );
}

type Runner = <T>(call: () => Promise<ActionResult<T>>, success: string, after?: () => void) => void;

function GroupsTab({ projectId, groups, busy, run }: { projectId: string; groups: TimelineGroupDTO[]; busy: boolean; run: Runner }) {
  const [name, setName] = useState("");
  const [parentId, setParentId] = useState("");
  const roots = groups.filter((group) => !group.parentId).sort((a, b) => a.sortOrder - b.sortOrder);
  const ordered = roots.flatMap((root) => [root, ...groups.filter((group) => group.parentId === root.id)]);

  return (
    <div className="space-y-4">
      <ul className="space-y-1.5">
        {ordered.map((group) => (
          <GroupRow key={`${group.id}-${group.version}`} group={group} projectId={projectId} roots={roots} busy={busy} run={run} />
        ))}
        {groups.length === 0 && <li className="py-6 text-center text-sm text-zinc-400">Chưa có giai đoạn nào</li>}
      </ul>
      <form
        className="space-y-2 border-t border-zinc-100 pt-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!name.trim()) return;
          run(
            () => saveGroupAction({ projectId, parentId: parentId || null, kind: parentId ? "SCOPE" : "PHASE", name }),
            "Đã thêm",
            () => setName(""),
          );
        }}
      >
        <div className="flex gap-2">
          <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Tên giai đoạn hoặc mảng" className="tf-field !min-h-9 text-sm" aria-label="Tên giai đoạn hoặc mảng mới" />
          <button type="submit" disabled={busy || !name.trim()} className="tf-button-primary !min-h-9 shrink-0 !px-3 !py-1.5 text-sm">
            <Plus size={15} aria-hidden="true" />
            Thêm
          </button>
        </div>
        <select value={parentId} onChange={(event) => setParentId(event.target.value)} className="tf-field !min-h-9 text-sm" aria-label="Thuộc giai đoạn">
          <option value="">Giai đoạn mới</option>
          {roots.map((root) => (
            <option key={root.id} value={root.id}>Mảng trong {root.name}</option>
          ))}
        </select>
      </form>
    </div>
  );
}

function GroupRow({ group, projectId, roots, busy, run }: { group: TimelineGroupDTO; projectId: string; roots: TimelineGroupDTO[]; busy: boolean; run: Runner }) {
  const [name, setName] = useState(group.name);
  return (
    <li className={`flex items-center gap-2 ${group.parentId ? "pl-5" : ""}`}>
      <input
        value={name}
        onChange={(event) => setName(event.target.value)}
        onBlur={() => {
          if (name.trim() && name !== group.name) {
            run(() => saveGroupAction({ id: group.id, expectedVersion: group.version, projectId, parentId: group.parentId, kind: group.kind, name }), "Đã đổi tên");
          }
        }}
        className={`tf-field !min-h-9 text-sm ${group.parentId ? "" : "font-semibold"}`}
        aria-label={`Tên ${group.parentId ? "mảng" : "giai đoạn"} ${group.name}`}
      />
      {group.parentId && roots.length > 1 && (
        <select
          value={group.parentId}
          onChange={(event) => run(() => saveGroupAction({ id: group.id, expectedVersion: group.version, projectId, parentId: event.target.value, kind: "SCOPE", name: group.name }), "Đã chuyển mảng")}
          className="tf-field !min-h-9 !w-32 shrink-0 text-xs"
          aria-label={`Giai đoạn chứa ${group.name}`}
        >
          {roots.map((root) => (
            <option key={root.id} value={root.id}>{root.name}</option>
          ))}
        </select>
      )}
      <button
        type="button"
        disabled={busy}
        onClick={() => run(() => deleteGroupAction(projectId, group.id, group.version), "Đã xoá, task trong nhóm chuyển sang Chưa xếp nhóm")}
        className="tf-icon-button shrink-0"
        aria-label={`Xoá ${group.name}`}
      >
        <Trash2 size={15} aria-hidden="true" />
      </button>
    </li>
  );
}

function MilestonesTab({ projectId, milestones, busy, run }: { projectId: string; milestones: MilestoneDTO[]; busy: boolean; run: Runner }) {
  const [title, setTitle] = useState("");
  const [onDate, setOnDate] = useState<ISODate>(todayVN());
  const [isFixed, setIsFixed] = useState(false);
  const [isEventDay, setIsEventDay] = useState(false);
  return (
    <div className="space-y-4">
      <ul className="space-y-3">
        {[...milestones].sort((a, b) => a.onDate.localeCompare(b.onDate)).map((milestone) => (
          <MilestoneRow key={`${milestone.id}-${milestone.version}`} milestone={milestone} projectId={projectId} busy={busy} run={run} />
        ))}
        {milestones.length === 0 && <li className="py-6 text-center text-sm text-zinc-400">Chưa có mốc nào</li>}
      </ul>
      <form
        className="space-y-2 border-t border-zinc-100 pt-4"
        onSubmit={(event) => {
          event.preventDefault();
          run(() => saveMilestoneAction({ projectId, title, onDate, isFixed, isEventDay }), "Đã thêm mốc", () => {
            setTitle("");
            setIsFixed(false);
            setIsEventDay(false);
          });
        }}
      >
        <input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Tên mốc" className="tf-field !min-h-9 text-sm" aria-label="Tên mốc mới" />
        <DateField hideLabel compact ariaLabel="Ngày của mốc mới" value={onDate} onChange={setOnDate} />
        <div className="flex items-center gap-3">
          <label className="flex shrink-0 items-center gap-1.5 text-sm text-zinc-700">
            <input type="checkbox" checked={isFixed} onChange={(event) => setIsFixed(event.target.checked)} className="h-4 w-4 accent-zinc-900" />
            Cố định
          </label>
          <label className="flex shrink-0 items-center gap-1.5 text-sm text-zinc-700">
            <input type="checkbox" checked={isEventDay} onChange={(event) => setIsEventDay(event.target.checked)} className="h-4 w-4 accent-brand-600" />
            Ngày sự kiện
          </label>
          <button type="submit" disabled={busy || !title.trim() || !onDate} className="tf-button-primary !min-h-9 ml-auto shrink-0 !px-3 !py-1.5 text-sm">
            <Plus size={15} aria-hidden="true" />
            Thêm
          </button>
        </div>
      </form>
    </div>
  );
}

function MilestoneRow({ milestone, projectId, busy, run }: { milestone: MilestoneDTO; projectId: string; busy: boolean; run: Runner }) {
  const [onDate, setOnDate] = useState(milestone.onDate);
  const [reason, setReason] = useState("");
  const dateChanged = onDate !== milestone.onDate;
  const needsReason = milestone.isFixed && dateChanged;
  return (
    <li className="space-y-2 rounded-[10px] bg-zinc-50 p-3">
      <div className="flex items-center gap-2">
        {milestone.isFixed && <Lock size={13} className="shrink-0 text-zinc-700" aria-label="Cố định" />}
        <p className="min-w-0 flex-1 truncate text-sm font-semibold text-zinc-800">{milestone.title}</p>
        <button
          type="button"
          disabled={busy}
          onClick={() => run(() => saveMilestoneAction({ id: milestone.id, expectedVersion: milestone.version, projectId, title: milestone.title, onDate: milestone.onDate, isFixed: !milestone.isFixed, isEventDay: milestone.isEventDay }), milestone.isFixed ? "Đã bỏ cố định" : "Đã đặt cố định")}
          className="text-xs font-medium text-zinc-500 hover:text-zinc-900"
        >
          {milestone.isFixed ? "Bỏ cố định" : "Đặt cố định"}
        </button>
        <button
          type="button"
          disabled={busy}
          aria-pressed={milestone.isEventDay}
          onClick={() => run(() => saveMilestoneAction({ id: milestone.id, expectedVersion: milestone.version, projectId, title: milestone.title, onDate: milestone.onDate, isFixed: milestone.isFixed, isEventDay: !milestone.isEventDay }), milestone.isEventDay ? "Đã bỏ ngày sự kiện" : "Đã đặt ngày sự kiện")}
          className={`text-xs font-medium ${milestone.isEventDay ? "text-brand-700 hover:text-brand-800" : "text-zinc-500 hover:text-zinc-900"}`}
        >
          {milestone.isEventDay ? "Bỏ ngày sự kiện" : "Ngày sự kiện"}
        </button>
        <button type="button" disabled={busy} onClick={() => run(() => deleteMilestoneAction(projectId, milestone.id, milestone.version), "Đã xoá mốc")} className="tf-icon-button shrink-0" aria-label={`Xoá mốc ${milestone.title}`}>
          <Trash2 size={15} aria-hidden="true" />
        </button>
      </div>
      <DateField hideLabel compact ariaLabel={`Ngày của mốc ${milestone.title}`} value={onDate} onChange={setOnDate} />
      {needsReason && (
        <input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Lý do đổi mốc cố định" className="tf-field !min-h-9 bg-white text-sm" aria-label="Lý do đổi mốc cố định" />
      )}
      {dateChanged && (
        <div className="flex gap-2">
          <button
            type="button"
            disabled={busy || (needsReason && !reason.trim())}
            onClick={() => run(() => saveMilestoneAction({ id: milestone.id, expectedVersion: milestone.version, projectId, title: milestone.title, onDate, isFixed: milestone.isFixed, isEventDay: milestone.isEventDay, reason: reason || undefined }), `Đã dời mốc sang ${formatDayMonth(onDate)}`)}
            className="tf-button-primary !min-h-8 !px-3 !py-1 text-xs"
          >
            {milestone.isFixed ? "Đổi mốc" : "Lưu ngày"}
          </button>
          <button type="button" onClick={() => { setOnDate(milestone.onDate); setReason(""); }} className="text-xs font-medium text-zinc-500 hover:text-zinc-900">
            Huỷ
          </button>
        </div>
      )}
    </li>
  );
}

function DependenciesTab({ projectId, tasks, endpoints, timeline, busy, run }: { projectId: string; tasks: TaskDTO[]; endpoints: TaskDTO[]; timeline: ProjectTimelineDTO; busy: boolean; run: Runner }) {
  const [predecessorId, setPredecessorId] = useState("");
  const [successorId, setSuccessorId] = useState("");
  const [type, setType] = useState<DependencyType>("FS");
  const [lag, setLag] = useState(0);
  const title = (id: string) => tasks.find((task) => task.id === id)?.title ?? "Task";
  return (
    <div className="space-y-4">
      <ul className="space-y-2">
        {timeline.dependencies.map((dep) => (
          <li key={dep.id} className="flex items-start gap-2 rounded-[10px] bg-zinc-50 p-3">
            <div className="min-w-0 flex-1 text-sm">
              <p className="flex flex-wrap items-center gap-1 font-medium text-zinc-800">
                <span className="truncate">{title(dep.predecessorId)}</span>
                <ArrowRight size={13} className="shrink-0 text-zinc-400" aria-label="rồi" />
                <span className="truncate">{title(dep.successorId)}</span>
              </p>
              <p className="mt-0.5 text-xs text-zinc-500">
                {DEPENDENCY_LABELS[dep.type].short}
                {dep.lagWorkingDays !== 0 && ` · ${dep.lagWorkingDays > 0 ? `chờ ${dep.lagWorkingDays}` : `sớm ${-dep.lagWorkingDays}`} ngày làm`}
              </p>
            </div>
            <button type="button" disabled={busy} onClick={() => run(() => deleteDependencyAction(projectId, dep.id, dep.version), "Đã xoá liên kết")} className="tf-icon-button shrink-0" aria-label="Xoá liên kết">
              <Trash2 size={15} aria-hidden="true" />
            </button>
          </li>
        ))}
        {timeline.dependencies.length === 0 && <li className="py-6 text-center text-sm text-zinc-400">Chưa có liên kết nào</li>}
      </ul>
      <form
        className="space-y-2 border-t border-zinc-100 pt-4"
        onSubmit={(event) => {
          event.preventDefault();
          run(() => saveDependencyAction(projectId, { predecessorId, successorId, type, lagWorkingDays: lag }), "Đã thêm liên kết", () => {
            setPredecessorId("");
            setSuccessorId("");
            setLag(0);
          });
        }}
      >
        <select value={predecessorId} onChange={(event) => setPredecessorId(event.target.value)} className="tf-field !min-h-9 text-sm" aria-label="Việc trước">
          <option value="">Việc trước</option>
          {endpoints.map((task) => <option key={task.id} value={task.id}>{task.title}</option>)}
        </select>
        <select value={type} onChange={(event) => setType(event.target.value as DependencyType)} className="tf-field !min-h-9 text-sm" aria-label="Kiểu liên kết">
          {(Object.keys(DEPENDENCY_LABELS) as DependencyType[]).map((key) => (
            <option key={key} value={key}>{DEPENDENCY_LABELS[key].label}</option>
          ))}
        </select>
        <select value={successorId} onChange={(event) => setSuccessorId(event.target.value)} className="tf-field !min-h-9 text-sm" aria-label="Việc sau">
          <option value="">Việc sau</option>
          {endpoints.filter((task) => task.id !== predecessorId).map((task) => <option key={task.id} value={task.id}>{task.title}</option>)}
        </select>
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-2 text-sm text-zinc-700">
            Chờ
            <input type="number" value={lag} min={-30} max={60} onChange={(event) => setLag(Number(event.target.value) || 0)} className="tf-field !min-h-9 !w-20 text-sm" aria-label="Số ngày làm việc chờ, số âm là làm sớm" />
            ngày làm
          </label>
          <button type="submit" disabled={busy || !predecessorId || !successorId} className="tf-button-primary !min-h-9 ml-auto shrink-0 !px-3 !py-1.5 text-sm">
            <Plus size={15} aria-hidden="true" />
            Thêm
          </button>
        </div>
      </form>
    </div>
  );
}

function CalendarTab({ projectId, timeline, busy, run }: { projectId: string; timeline: ProjectTimelineDTO; busy: boolean; run: Runner }) {
  const calendar = timeline.calendar;
  const [weekdays, setWeekdays] = useState<number[]>(calendar?.weekdays ?? []);
  const [exceptions, setExceptions] = useState(calendar?.exceptions ?? []);
  const [effectiveFrom, setEffectiveFrom] = useState<ISODate>(todayVN());
  const [newDate, setNewDate] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [newWorking, setNewWorking] = useState(false);
  const editable = timeline.canEditCalendar;

  return (
    <form
      className="space-y-5"
      onSubmit={(event) => {
        event.preventDefault();
        run(() => saveCalendarAction({ projectId, effectiveFrom, weekdays, exceptions }), "Đã lưu lịch làm việc");
      }}
    >
      {!calendar && <p className="rounded-[8px] bg-amber-50 px-3 py-2 text-sm text-amber-800">Dự án chưa có lịch làm việc</p>}
      <fieldset disabled={!editable || busy} className="space-y-2">
        <legend className="text-xs font-semibold text-zinc-500">Ngày làm việc trong tuần</legend>
        <div className="flex flex-wrap gap-1.5">
          {WEEKDAYS.map((day) => {
            const on = weekdays.includes(day.value);
            return (
              <button
                key={day.value}
                type="button"
                aria-pressed={on}
                onClick={() => setWeekdays((current) => (on ? current.filter((value) => value !== day.value) : [...current, day.value]))}
                className={`h-9 w-11 rounded-[8px] text-sm font-medium transition-colors ${on ? "bg-brand-400 text-[#182008]" : "bg-zinc-100 text-zinc-500 hover:bg-zinc-200"}`}
              >
                {day.label}
              </button>
            );
          })}
        </div>
      </fieldset>
      <fieldset disabled={!editable || busy} className="space-y-2">
        <legend className="text-xs font-semibold text-zinc-500">Ngày ngoại lệ</legend>
        <ul className="space-y-1.5">
          {exceptions.map((item) => (
            <li key={item.date} className="flex items-center gap-2 text-sm">
              <span className="w-14 shrink-0 tabular-nums text-zinc-700">{formatDayMonth(item.date)}</span>
              <span className={`tf-badge ${item.working ? "bg-blue-50 text-blue-700" : "bg-zinc-100 text-zinc-600"}`}>{item.working ? "Làm bù" : "Nghỉ"}</span>
              <span className="min-w-0 flex-1 truncate text-zinc-500">{item.label}</span>
              <button type="button" onClick={() => setExceptions((current) => current.filter((value) => value.date !== item.date))} className="tf-icon-button shrink-0" aria-label={`Bỏ ngày ${formatDayMonth(item.date)}`}>
                <X size={14} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap items-center gap-2">
          <DateField hideLabel compact ariaLabel="Ngày ngoại lệ" value={newDate} onChange={setNewDate} className="w-44" />
          <select value={newWorking ? "1" : "0"} onChange={(event) => setNewWorking(event.target.value === "1")} className="tf-field !min-h-9 !w-28 text-sm" aria-label="Loại ngày ngoại lệ">
            <option value="0">Nghỉ</option>
            <option value="1">Làm bù</option>
          </select>
          <input value={newLabel} onChange={(event) => setNewLabel(event.target.value)} placeholder="Tên ngày" className="tf-field !min-h-9 min-w-0 flex-1 text-sm" aria-label="Tên ngày ngoại lệ" />
          <button
            type="button"
            disabled={!newDate || exceptions.some((item) => item.date === newDate)}
            onClick={() => {
              setExceptions((current) => [...current, { date: newDate, working: newWorking, label: newLabel.trim() || null }].sort((a, b) => a.date.localeCompare(b.date)));
              setNewDate("");
              setNewLabel("");
            }}
            className="tf-button-secondary !min-h-9 !px-3 !py-1.5 text-sm"
          >
            Thêm ngày
          </button>
        </div>
      </fieldset>
      {editable ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-zinc-100 pt-4">
          <div className="flex items-center gap-2 text-sm text-zinc-700">
            <span>Áp dụng từ</span>
            <DateField hideLabel compact ariaLabel="Ngày bắt đầu áp dụng" value={effectiveFrom} onChange={setEffectiveFrom} className="w-44" />
          </div>
          <button type="submit" disabled={busy || weekdays.length === 0} className="tf-button-primary !min-h-9 ml-auto !px-3 !py-1.5 text-sm">
            Lưu lịch
          </button>
        </div>
      ) : (
        <p className="text-sm text-zinc-500">Chỉ Admin hoặc chủ dự án sửa lịch làm việc</p>
      )}
    </form>
  );
}
