"use client";

import { useEffect, useMemo, useRef, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Check, CornerLeftUp, LayoutTemplate, ListChecks, Pencil, Plus, Trash2, UserRound, X } from "lucide-react";
import Avatar from "@/components/Avatar";
import { useInteraction } from "@/components/InteractionProvider";
import { useTaskDialog } from "./taskDialogContext";
import { stepDuePatch, stepTickStatus } from "./stepQuickEdit";
import { useQuickTaskEdits, type QuickPatch } from "./useQuickTaskEdits";
import {
  addSubtaskAction,
  applyTaskTemplateAction,
  deleteTaskTemplateAction,
  getProjectRolesAction,
  getTaskStepsAction,
  getTaskTemplateAction,
  listRolesAction,
  listTaskTemplatesAction,
  saveTaskTemplateAction,
  setStepParentAction,
} from "@/app/actions/workloadTimeline";
import { isClosedTaskStatus, TASK_CANCELLED, taskStatusLabel, type MemberDTO, type TaskDTO } from "@/lib/types";
import {
  type ActionResult,
  type ISODate,
  type RoleDTO,
  type SubtaskDTO,
  type TaskStepSummaryDTO,
  type TaskStepsDTO,
  type TaskTemplateDTO,
  type TaskTemplateSummaryDTO,
  type WorkCalendarDTO,
} from "@/lib/workload/stageAContract";
import { diffDays, formatDayMonth, isoToDateVN, stepOffsetLabel, templateDate, todayVN } from "@/lib/workload/timelineDates";

type EditorStep = { id: number; title: string; offset: string; roleId: string; legacy: string | null };
type EditorState = { id?: string; version?: number; name: string; shared: boolean; steps: EditorStep[] };
type Mode = { kind: "pick" } | { kind: "edit"; editor: EditorState } | null;

const STATUS_TEXT: Record<string, string> = { IN_PROGRESS: "text-blue-700", WAITING_APPROVAL: "text-violet-700", CHANGES_REQUESTED: "text-rose-700" };

let editorSeq = 1;
const LEGACY_ROLE = "__legacy";
const editorStep = (title = "", offset: number | null = null, roleId: string | null = null, legacy: string | null = null): EditorStep => ({
  id: editorSeq++,
  title,
  offset: offset === null ? "" : String(offset),
  roleId: roleId ?? (legacy ? LEGACY_ROLE : ""),
  legacy: roleId ? null : legacy,
});

const shortName = (name: string) => name.trim().split(/\s+/).pop() ?? name;

function refusal(result: Extract<ActionResult<unknown>, { ok: false }>) {
  return result.blockers?.length ? result.message + ": " + result.blockers.join(", ") : result.message;
}

/** Ô chọn PIC gọn: avatar và tên ngắn, để trống hiện nhãn gợi ý (vai trò hoặc Theo việc). */
function PicSelect({
  value,
  members,
  placeholder,
  label,
  disabled,
  attention,
  compact,
  onChange,
}: {
  value: string | null;
  members: MemberDTO[];
  placeholder: string;
  label: string;
  disabled?: boolean;
  /** Còn trống mà cần chọn: viền brand. */
  attention?: boolean;
  /** Màn hẹp chỉ hiện avatar. */
  compact?: boolean;
  onChange: (userId: string | null) => void;
}) {
  const member = value ? members.find((item) => item.userId === value) : null;
  const flagged = Boolean(attention && !member);
  return (
    <span
      className={`relative inline-flex h-7 ${compact ? "w-8 sm:w-[118px]" : "w-[118px]"} shrink-0 items-center gap-1.5 rounded-[6px] px-1.5 text-xs transition-colors duration-150 focus-within:ring-1 focus-within:ring-brand-300 ${
        flagged ? "bg-brand-50 ring-1 ring-brand-300" : disabled ? "" : "hover:bg-zinc-100"
      }`}
      title={member?.user.name ?? placeholder}
    >
      {member ? (
        <Avatar id={member.userId} name={member.user.name} avatarUrl={member.user.avatarUrl} className="h-5 w-5 shrink-0 text-[9px]" />
      ) : (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-dashed border-zinc-300 text-zinc-300" aria-hidden="true">
          <UserRound size={11} />
        </span>
      )}
      <span className={`min-w-0 truncate ${compact ? "hidden sm:block" : ""} ${member ? "text-zinc-700" : flagged ? "font-medium text-brand-700" : "text-zinc-400"}`}>{member ? shortName(member.user.name) : placeholder}</span>
      <select
        value={value ?? ""}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value || null)}
        aria-label={label}
        className="absolute inset-0 cursor-pointer opacity-0 disabled:cursor-default"
      >
        <option value="">{placeholder}</option>
        {members.map((item) => (
          <option key={item.userId} value={item.userId}>
            {item.user.name}
          </option>
        ))}
      </select>
    </span>
  );
}

/** W-63: các bước của một việc, áp template việc và lưu thành template. */
export default function TaskStepsPanel({
  projectId,
  task,
  tasks,
  members,
  calendar,
  stepSummaries,
  currentUserId,
  reviewEnabled,
  onOpenTask,
}: {
  projectId: string;
  task: TaskDTO;
  tasks: TaskDTO[];
  members: MemberDTO[];
  calendar: WorkCalendarDTO | null;
  stepSummaries: TaskStepSummaryDTO[];
  currentUserId: string;
  reviewEnabled: boolean;
  onOpenTask: (taskId: string) => void;
}) {
  const router = useRouter();
  const { notify } = useInteraction();
  const dialog = useTaskDialog();
  const quick = useQuickTaskEdits();
  const [data, setData] = useState<TaskStepsDTO | null>(null);
  const [mode, setMode] = useState<Mode>(null);
  const [error, setError] = useState<string | null>(null);
  const [subTitle, setSubTitle] = useState("");
  const [attaching, setAttaching] = useState(false);
  const [closeLater, setCloseLater] = useState(false);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    let cancelled = false;
    getTaskStepsAction(task.id).then((result) => {
      if (cancelled) return;
      if (result.ok) setData(result.data);
      else setError(result.message);
    });
    return () => {
      cancelled = true;
    };
  }, [task.id]);

  const taskById = useMemo(() => new Map(tasks.map((item) => [item.id, item])), [tasks]);
  const memberById = useMemo(() => new Map(members.map((member) => [member.userId, member])), [members]);
  const liveStatuses = data && !data.parentTaskId ? data.subtasks.map((sub) =>
    taskById.get(sub.taskId)?.status ?? sub.status).filter((status) => status !== TASK_CANCELLED) : null;
  const liveTotal = liveStatuses?.length ?? -1;
  const liveDone = liveStatuses?.filter((status) => status === "DONE").length ?? 0;
  const reportSteps = dialog?.reportSteps;
  useEffect(() => {
    reportSteps?.(liveTotal >= 0 ? { projectId, done: liveDone, total: liveTotal } : null);
  }, [reportSteps, projectId, liveDone, liveTotal]);
  useEffect(() => () => reportSteps?.(null), [reportSteps]);

  if (!data) {
    return error ? <p className="text-xs font-medium text-red-600">{error}</p> : null;
  }

  const isSubtask = Boolean(data.parentTaskId);
  const parent = data.parentTaskId ? taskById.get(data.parentTaskId) : null;
  const subtasks = data.subtasks.map((sub) => ({
    ...sub,
    status: taskById.get(sub.taskId)?.status ?? sub.status,
    title: taskById.get(sub.taskId)?.title ?? sub.title,
    assigneeId: taskById.get(sub.taskId)?.assigneeId ?? sub.assigneeId,
  }));
  const activeSubtasks = subtasks.filter((sub) => sub.status !== TASK_CANCELLED);
  const done = activeSubtasks.filter((sub) => sub.status === "DONE").length;
  const total = activeSubtasks.length;
  const today = todayVN();
  const steps = new Set(stepSummaries.filter(({ parentTaskId }) => parentTaskId).map(({ taskId }) => taskId));
  const parentCandidates = tasks.filter((item) =>
    item.id !== task.id && item.status !== TASK_CANCELLED && item.status !== "DONE" && !steps.has(item.id));

  /** Mở việc khác trong cùng dialog: hỏi lại nếu việc đang mở còn thay đổi chưa lưu. */
  function openTask(taskId: string) {
    if (!dialog || dialog.confirmLeave()) onOpenTask(taskId);
  }

  function refresh(next?: TaskStepsDTO) {
    if (next) setData(next);
    router.refresh();
  }

  function addSub(event: FormEvent) {
    event.preventDefault();
    const title = subTitle.trim();
    if (!title) return;
    setError(null);
    startTransition(async () => {
      const result = await addSubtaskAction(projectId, task.id, title);
      if (!result.ok) {
        setError(refusal(result));
        return;
      }
      setSubTitle("");
      setData((current) => current && { ...current, subtasks: [...current.subtasks, result.data] });
      router.refresh();
    });
  }

  function setParent(parentTaskId: string | null) {
    setError(null);
    startTransition(async () => {
      const result = await setStepParentAction(projectId, task.id, parentTaskId);
      if (!result.ok) {
        setError(refusal(result));
        return;
      }
      setAttaching(false);
      const title = parentTaskId ? taskById.get(parentTaskId)?.title : null;
      notify(title ? 'Đã gắn vào "' + title + '"' : "Đã tách khỏi việc cha");
      refresh(result.data);
    });
  }

  function openSaveAsTemplate() {
    const anchor = data!.anchorDate;
    const offsetOf = (date: string | null) => (date && anchor ? diffDays(anchor, date) : null);
    setMode({
      kind: "edit",
      editor: {
        name: task.title,
        shared: false,
        steps: activeSubtasks.map((sub) => editorStep(sub.title, offsetOf(sub.plannedEndOn ?? sub.dueOn ?? null))),
      },
    });
  }

  return (
    <section className="rounded-[10px] border border-zinc-200 bg-white p-4 sm:p-5" aria-labelledby={`steps-${task.id}`}>
      <div className="mb-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <ListChecks size={16} className="text-zinc-400" aria-hidden="true" />
          <h2 id={`steps-${task.id}`} className="text-sm font-semibold text-zinc-900">Các bước</h2>
          {total > 0 && <span className="text-xs tabular-nums text-zinc-400">{done}/{total}</span>}
        </div>
        {data.canEdit && !isSubtask && mode === null && (
          <div className="flex items-center gap-1">
            {!subtasks.length && !attaching && (
              <button type="button" onClick={() => { setError(null); setAttaching(true); }}
                className="rounded-[7px] px-2 py-1 text-xs font-medium text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900">
                Thuộc việc
              </button>
            )}
            {total > 0 && (
              <button type="button" onClick={openSaveAsTemplate} className="rounded-[7px] px-2 py-1 text-xs font-medium text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900">
                Lưu thành template
              </button>
            )}
            <button
              type="button"
              onClick={() => setMode({ kind: "pick" })}
              className="inline-flex items-center gap-1.5 rounded-[7px] border border-zinc-200 px-2.5 py-1 text-xs font-medium text-zinc-700 hover:border-brand-300 hover:text-brand-700"
            >
              <LayoutTemplate size={13} aria-hidden="true" />
              Template
            </button>
          </div>
        )}
      </div>

      {parent && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <button type="button" onClick={() => openTask(parent.id)} className="inline-flex min-w-0 max-w-full items-center gap-1.5 text-xs text-zinc-500 hover:text-zinc-900">
            <CornerLeftUp size={13} aria-hidden="true" />
            <span className="truncate">Bước của <span className="font-medium text-zinc-700">{parent.title}</span></span>
          </button>
          {data.canEdit && (
            <button type="button" disabled={pending} onClick={() => setParent(null)}
              className="shrink-0 rounded-[7px] px-2 py-1 text-xs font-medium text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900">
              Tách khỏi việc cha
            </button>
          )}
        </div>
      )}

      {attaching && mode === null && !isSubtask && !subtasks.length && (
        <div className="tf-popover-enter mb-3 flex items-center gap-2">
          <select autoFocus value="" disabled={pending} onChange={(event) => event.target.value && setParent(event.target.value)}
            className="tf-field !min-h-9 min-w-0 flex-1 !px-2 text-sm" aria-label="Thuộc việc">
            <option value="" disabled>Chọn việc cha</option>
            {parentCandidates.map((item) => {
              const pic = item.assigneeId ? memberById.get(item.assigneeId)?.user.name : null;
              const due = item.dueDate ? "hạn " + formatDayMonth(isoToDateVN(item.dueDate)) : null;
              return <option key={item.id} value={item.id}>{[item.title, pic ?? "Chưa giao", due].filter(Boolean).join(" · ")}</option>;
            })}
          </select>
          <button type="button" onClick={() => { setAttaching(false); setError(null); }} className="tf-button-secondary !min-h-9 !px-3 text-xs">Huỷ</button>
        </div>
      )}

      {dialog?.canMarkDone && !isSubtask && mode === null && total > 0 && done === total &&
        task.status !== "DONE" && dialog.status !== "DONE" && !closeLater && (
          <div className="tf-popover-enter mb-3 flex items-center gap-2 rounded-[10px] bg-brand-50 px-3 py-2" role="group" aria-label="Đóng việc cha">
            <span className="min-w-0 flex-1 text-sm font-medium text-zinc-800">Đóng việc cha?</span>
            <button type="button" onClick={() => setCloseLater(true)} className="px-1.5 text-xs font-medium text-zinc-500 hover:text-zinc-900">Để sau</button>
            <button type="button" onClick={dialog.markDone} className="tf-button-primary !min-h-7 !px-3 !py-0.5 text-xs">Đóng</button>
          </div>
        )}

      {total > 0 && (
        <div className="mb-3 h-1 overflow-hidden rounded-full bg-zinc-100" aria-hidden="true">
          <div className="h-full rounded-full bg-brand-400 transition-[width] duration-200" style={{ width: `${(done / total) * 100}%` }} />
        </div>
      )}

      {mode?.kind === "pick" && (
        <TemplatePicker
          projectId={projectId}
          taskId={task.id}
          anchor={data.anchorDate}
          calendar={calendar}
          members={members}
          onCancel={() => setMode(null)}
          onEdit={(editor) => setMode({ kind: "edit", editor })}
          onApplied={(next, name, count) => {
            notify(`Đã thêm ${count} bước từ "${name}"`);
            setMode(null);
            refresh(next);
          }}
        />
      )}

      {mode?.kind === "edit" && (
        <TemplateEditor
          initial={mode.editor}
          onCancel={() => setMode(null)}
          onSaved={(name, isNew) => {
            notify(isNew ? `Đã lưu template "${name}"` : `Đã cập nhật template "${name}"`);
            setMode({ kind: "pick" });
          }}
        />
      )}

      {mode === null && !isSubtask && (
        <div>
          <ul className="space-y-0.5">
            {subtasks.map((sub) => {
              const saved = taskById.get(sub.taskId);
              return (
                <StepRow key={sub.taskId} step={sub} task={saved && quick.apply(saved)} members={members} today={today}
                  currentUserId={currentUserId} reviewEnabled={reviewEnabled}
                  locked={!data.canEdit || !saved || quick.isSaving(saved)}
                  onSave={(patch) => saved && void quick.save(saved, patch)} onOpen={() => openTask(sub.taskId)} />
              );
            })}
          </ul>
          {data.canEdit && (
            <form onSubmit={addSub} className="mt-1 flex items-center gap-2.5 px-1">
              <Plus size={16} className="shrink-0 text-zinc-300" aria-hidden="true" />
              <input
                value={subTitle}
                onChange={(event) => setSubTitle(event.target.value)}
                placeholder="Thêm bước"
                aria-label="Thêm bước"
                disabled={pending}
                className="min-h-8 min-w-0 flex-1 bg-transparent text-sm text-zinc-800 outline-none placeholder:text-zinc-400"
              />
            </form>
          )}
        </div>
      )}

      {error && <p className="mt-2 text-xs font-medium text-red-600" role="alert">{error}</p>}
    </section>
  );
}

/** Một bước: tick xong, đổi người và hạn ngay trên dòng; bấm tên để mở đầy đủ. */
function StepRow({ step, task, members, today, currentUserId, reviewEnabled, locked, onSave, onOpen }: {
  step: SubtaskDTO; task: TaskDTO | undefined; members: MemberDTO[]; today: ISODate; currentUserId: string; reviewEnabled: boolean;
  locked: boolean; onSave: (patch: QuickPatch) => void; onOpen: () => void;
}) {
  const [before, setBefore] = useState<string>();
  const status = task?.status ?? step.status;
  const title = task?.title ?? step.title;
  const cancelled = status === TASK_CANCELLED;
  const closed = isClosedTaskStatus(status);
  const readOnly = locked || cancelled;
  const next = task && !cancelled ? stepTickStatus(task, currentUserId, reviewEnabled, before) : null;
  const dueOn = task ? (task.dueDate ? isoToDateVN(task.dueDate) : null) : step.dueOn ?? null;
  const shown = dueOn ?? step.plannedEndOn;
  const late = Boolean(!closed && shown && (shown < today || (step.plannedEndOn && step.plannedEndOn > shown)));
  return (
    <li className="flex min-h-9 items-center gap-2 rounded-[7px] px-1 hover:bg-zinc-50">
      <button type="button" role="checkbox" aria-checked={status === "DONE"} aria-label={`Xong: ${title}`} disabled={readOnly || !next}
        onClick={() => { if (!next) return; setBefore(status); onSave({ status: next }); }}
        className="group/tick -m-1 flex h-8 w-7 shrink-0 items-center justify-center rounded-[6px] outline-none focus-visible:ring-2 focus-visible:ring-brand-400">
        <span className={`flex h-[18px] w-[18px] items-center justify-center rounded-[5px] border transition-colors ${
          status === "DONE" ? "border-emerald-600 bg-emerald-600 text-white" : cancelled ? "border-zinc-200 bg-zinc-100" : "border-zinc-300 bg-white group-enabled/tick:group-hover/tick:border-emerald-600"}`}>
          {status === "DONE" && <Check size={13} strokeWidth={3} aria-hidden="true" />}
        </span>
      </button>
      <button type="button" onClick={onOpen} title={title}
        className={`min-h-8 min-w-0 flex-1 truncate text-left text-sm hover:underline ${closed ? "text-zinc-400 line-through" : "text-zinc-800"}`}>{title}</button>
      {status !== "TODO" && status !== "DONE" && (
        <span className={`hidden shrink-0 text-xs sm:block ${STATUS_TEXT[status] ?? "text-zinc-400"}`}>{cancelled ? "Đã huỷ" : taskStatusLabel(status)}</span>
      )}
      <PicSelect compact value={task ? task.assigneeId : step.assigneeId} members={members} placeholder="Chưa giao" label={`Người phụ trách: ${title}`}
        disabled={readOnly} onChange={(assigneeId) => onSave({ assigneeId })} />
      <DueCell key={dueOn ?? "none"} value={dueOn} shown={shown} late={late} label={`Hạn: ${title}`} disabled={readOnly || !task}
        onCommit={(day) => task && onSave(stepDuePatch(task, day))} />
    </li>
  );
}

/** Chọn bằng lịch thì lưu ngay; gõ phím thì lưu khi rời ô hoặc Enter, để không lưu ngày đang gõ dở. */
function DueCell({ value, shown, late, label, disabled, onCommit }: {
  value: ISODate | null; shown: ISODate | null; late: boolean; label: string; disabled: boolean; onCommit: (day: ISODate | null) => void;
}) {
  const [draft, setDraft] = useState(value ?? "");
  const typing = useRef(false);
  const commit = (day: string) => {
    typing.current = false;
    if (day === (value ?? "")) return;
    if (day && day < "2000-01-01") { setDraft(value ?? ""); return; }
    onCommit(day || null);
  };
  const text = shown ? formatDayMonth(shown) : "Hạn";
  return (
    <span title={value ? "Hạn" : shown ? "Kết thúc kế hoạch, chưa đặt hạn" : "Chưa đặt hạn"}
      className={`relative inline-flex h-7 w-12 shrink-0 items-center justify-center rounded-[6px] text-xs tabular-nums focus-within:ring-1 focus-within:ring-brand-300 ${
        late ? "bg-red-50 font-semibold text-red-700" : shown ? "text-zinc-600" : "text-zinc-400"} ${disabled || late ? "" : "hover:bg-zinc-100"}`}>
      {!shown && disabled ? "" : text}
      <input type="date" value={draft} min="2000-01-01" max="2100-12-31" aria-label={label} disabled={disabled}
        onClick={(event) => { try { event.currentTarget.showPicker(); } catch { /* Trình duyệt không hỗ trợ: vẫn gõ được. */ } }}
        onKeyDown={(event) => {
          if (event.key === "Enter") { event.preventDefault(); commit(event.currentTarget.value); }
          else if (event.key !== "Tab" && event.key !== "Escape") typing.current = true;
        }}
        onChange={(event) => { setDraft(event.target.value); if (!typing.current) commit(event.target.value); }}
        onBlur={(event) => { if (event.currentTarget.validity.badInput) setDraft(value ?? ""); else commit(event.currentTarget.value); }}
        className="absolute inset-0 w-full cursor-pointer opacity-0 disabled:cursor-default" />
    </span>
  );
}

function TemplatePicker({
  projectId,
  taskId,
  anchor,
  calendar,
  members,
  onCancel,
  onEdit,
  onApplied,
}: {
  projectId: string;
  taskId: string;
  anchor: string | null;
  calendar: WorkCalendarDTO | null;
  members: MemberDTO[];
  onCancel: () => void;
  onEdit: (editor: EditorState) => void;
  onApplied: (next: TaskStepsDTO, name: string, count: number) => void;
}) {
  const { notify } = useInteraction();
  const [templates, setTemplates] = useState<TaskTemplateSummaryDTO[] | null>(null);
  const [detail, setDetail] = useState<TaskTemplateDTO | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  /** PIC sửa riêng từng dòng, theo stepKey. Chỉ dùng cho lần áp này. */
  const [assignees, setAssignees] = useState<Record<string, string | null>>({});
  /** W-64: người chọn theo vai trò trong lần áp này. Thiếu thì lấy theo dự án; không lưu ngược vào dự án. */
  const [roleChoice, setRoleChoice] = useState<Record<string, string | null>>({});
  const templateRequest = useRef<{ id: string } | null>(null);
  const [roles, setRoles] = useState<RoleDTO[]>([]);
  const [projectRoles, setProjectRoles] = useState<Map<string, string | null>>(new Map());
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const today = todayVN();
  const dateOf = (offset: number | null) => (offset !== null && anchor ? templateDate(anchor, offset, calendar).date : null);

  function choose(id: string) {
    if (templateRequest.current?.id === id) return;
    const request = { id };
    templateRequest.current = request;
    setError(null);
    startTransition(async () => {
      const result = await getTaskTemplateAction(id);
      if (templateRequest.current !== request) return;
      if (!result.ok) {
        templateRequest.current = null;
        setError(result.message);
        return;
      }
      setDetail(result.data);
      setAssignees({});
      setRoleChoice({});
      // Bước đã qua hạn mặc định bỏ chọn, như việc đã qua ở template sự kiện W-55.
      const past = (step: TaskTemplateDTO["steps"][number]) => {
        const date = dateOf(step.dueOffset);
        return Boolean(date && date < today);
      };
      setSelected(new Set(result.data.steps.filter((step) => !past(step)).map((step) => step.key)));
    });
  }

  function load(keep?: string | null) {
    startTransition(async () => {
      const result = await listTaskTemplatesAction();
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setTemplates(result.data);
      const wanted = keep ?? result.data[0]?.id ?? null;
      if (wanted && result.data.some((item) => item.id === wanted)) choose(wanted);
      else setDetail(null);
    });
  }

  useEffect(() => {
    load();
    let cancelled = false;
    Promise.all([listRolesAction(), getProjectRolesAction(projectId)]).then(([roleResult, projectResult]) => {
      if (cancelled) return;
      if (roleResult.ok) setRoles(roleResult.data);
      if (projectResult.ok) setProjectRoles(new Map(projectResult.data.map((item) => [item.roleId, item.userId])));
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const roleUser = (roleId: string) => (roleId in roleChoice ? roleChoice[roleId] : projectRoles.get(roleId) ?? null);
  const picOf = (step: TaskTemplateDTO["steps"][number]) =>
    step.key in assignees ? assignees[step.key] : step.roleId ? roleUser(step.roleId) : null;
  const usedRoles = detail
    ? [...new Map(detail.steps.filter((step) => step.roleId).map((step) => [step.roleId!, roles.find((role) => role.id === step.roleId)?.name ?? step.roleLabel ?? ""])).entries()]
    : [];
  const roleSelected = (roleId: string) => Boolean(detail?.steps.some((step) => step.roleId === roleId && selected.has(step.key)));
  const unresolved = detail ? detail.steps.filter((step) => step.roleId && selected.has(step.key) && !picOf(step)) : [];

  function chooseRolePerson(roleId: string, userId: string | null) {
    setRoleChoice((current) => ({ ...current, [roleId]: userId }));
    // Đổi người theo vai trò thì mọi dòng cùng vai trò đổi theo, bỏ PIC sửa riêng của các dòng đó.
    setAssignees((current) => {
      const next = { ...current };
      for (const step of detail?.steps ?? []) if (step.roleId === roleId) delete next[step.key];
      return next;
    });
  }

  function apply() {
    if (!detail || unresolved.length) return;
    setError(null);
    const chosen = Object.fromEntries(detail.steps.filter((step) => selected.has(step.key)).map((step) => [step.key, picOf(step)]));
    startTransition(async () => {
      const result = await applyTaskTemplateAction(projectId, { taskId, templateId: detail.id, templateVersion: detail.version, stepKeys: [...selected], assignees: chosen });
      if (!result.ok) {
        setError(refusal(result));
        return;
      }
      onApplied(result.data, detail.name, selected.size);
    });
  }

  function remove(item: TaskTemplateSummaryDTO) {
    startTransition(async () => {
      const result = await deleteTaskTemplateAction(item.id, item.version);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setConfirmDelete(null);
      notify(`Đã xoá template "${item.name}"`);
      load(detail?.id === item.id ? null : detail?.id);
    });
  }

  return (
    <div className="space-y-3 rounded-[12px] bg-zinc-50 p-3" aria-busy={pending}>
      {templates === null ? (
        <p className="py-4 text-center text-sm text-zinc-400">Đang tải…</p>
      ) : (
        <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Chọn template việc">
          {templates.map((item) => {
            const active = item.id === detail?.id;
            return (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => choose(item.id)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors duration-150 ${
                  active ? "border-brand-400 bg-white text-zinc-900" : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300"
                }`}
              >
                {item.name}
                <span className="tabular-nums text-zinc-400">{item.stepCount}</span>
                {item.isMine && !item.shared && <span className="text-zinc-400">· Riêng tư</span>}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => onEdit({ name: "", shared: false, steps: [editorStep(), editorStep()] })}
            className="inline-flex items-center gap-1 rounded-full border border-dashed border-zinc-300 px-3 py-1 text-xs font-medium text-zinc-500 hover:border-brand-400 hover:text-brand-700"
          >
            <Plus size={12} aria-hidden="true" />
            Tạo template
          </button>
        </div>
      )}

      {detail && (
        <div className="rounded-[10px] bg-white p-2 ring-1 ring-zinc-200">
          <div className="flex items-center justify-between gap-2 px-1 pb-1.5">
            <span className="text-xs text-zinc-500">{detail.isMine ? "Của bạn" : detail.ownerName}</span>
            {detail.canEdit && (
              <span className="flex items-center gap-1">
                {confirmDelete === detail.id ? (
                  <>
                    <button type="button" onClick={() => setConfirmDelete(null)} className="px-1 text-xs font-medium text-zinc-500 hover:text-zinc-900">Huỷ</button>
                    <button type="button" onClick={() => remove(detail)} className="px-1 text-xs font-semibold text-red-600 hover:text-red-700">Xoá</button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        onEdit({
                          id: detail.id,
                          version: detail.version,
                          name: detail.name,
                          shared: detail.shared,
                          steps: detail.steps.map((step) => editorStep(step.title, step.dueOffset, step.roleId, step.roleId ? null : step.roleLabel)),
                        })
                      }
                      className="tf-icon-button !h-7 !min-h-7 !w-7"
                      aria-label={`Sửa template ${detail.name}`}
                    >
                      <Pencil size={13} aria-hidden="true" />
                    </button>
                    <button type="button" onClick={() => setConfirmDelete(detail.id)} className="tf-icon-button !h-7 !min-h-7 !w-7" aria-label={`Xoá template ${detail.name}`}>
                      <Trash2 size={13} aria-hidden="true" />
                    </button>
                  </>
                )}
              </span>
            )}
          </div>
          {usedRoles.length > 0 && (
            <div className="mb-1 flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-zinc-100 px-1 pb-2" role="group" aria-label="Người theo vai trò">
              {usedRoles.map(([roleId, name]) => {
                const active = roleSelected(roleId);
                return (
                  <span key={roleId} className={`inline-flex items-center gap-1 transition-opacity duration-150 ${active ? "" : "opacity-50"}`}>
                    <span className="text-xs font-medium text-zinc-500">{name}</span>
                    <PicSelect
                      value={roleUser(roleId)}
                      members={members}
                      placeholder="Chọn người"
                      label={`Người giữ vai trò ${name}`}
                      attention={active}
                      onChange={(userId) => chooseRolePerson(roleId, userId)}
                    />
                  </span>
                );
              })}
            </div>
          )}
          <ul>
            {detail.steps.map((step) => {
              const date = dateOf(step.dueOffset);
              const past = Boolean(date && date < today);
              return (
                <li key={step.key}>
                  <label className="flex min-h-8 items-center gap-2.5 rounded-[7px] px-1 text-sm hover:bg-zinc-50">
                    <input
                      type="checkbox"
                      checked={selected.has(step.key)}
                      onChange={(event) =>
                        setSelected((current) => {
                          const next = new Set(current);
                          if (event.target.checked) next.add(step.key);
                          else next.delete(step.key);
                          return next;
                        })
                      }
                      className="h-4 w-4 shrink-0 accent-brand-500"
                    />
                    <span className={`min-w-0 flex-1 truncate ${past ? "text-zinc-400" : ""}`}>{step.title}</span>
                    <PicSelect
                      value={picOf(step)}
                      members={members}
                      placeholder={step.roleId ? "Chọn người" : step.roleLabel ?? "Theo việc"}
                      label={`PIC của bước ${step.title}`}
                      attention={Boolean(step.roleId && selected.has(step.key))}
                      onChange={(userId) => setAssignees((current) => ({ ...current, [step.key]: userId }))}
                    />
                    {past && <span className="hidden shrink-0 text-xs text-zinc-400 sm:inline">đã qua</span>}
                    <span className="hidden w-10 shrink-0 text-right text-xs tabular-nums text-zinc-400 sm:inline">{step.dueOffset !== null ? stepOffsetLabel(step.dueOffset) : ""}</span>
                    <span className="w-10 shrink-0 text-right text-xs tabular-nums text-zinc-600">{date ? formatDayMonth(date) : ""}</span>
                  </label>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {error && <p className="text-xs font-medium text-red-600" role="alert">{error}</p>}

      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="tf-button-secondary !min-h-8 !px-3 !py-1 text-xs">Huỷ</button>
        <button type="button" onClick={apply} disabled={!detail || !selected.size || unresolved.length > 0 || pending} className="tf-button-primary !min-h-8 !px-3 !py-1 text-xs">
          Thêm {selected.size} bước
        </button>
      </div>
    </div>
  );
}

function TemplateEditor({
  initial,
  onCancel,
  onSaved,
}: {
  initial: EditorState;
  onCancel: () => void;
  onSaved: (name: string, isNew: boolean) => void;
}) {
  const [name, setName] = useState(initial.name);
  const [shared, setShared] = useState(initial.shared);
  const [list, setList] = useState<EditorStep[]>(initial.steps.length ? initial.steps : [editorStep()]);
  const [roles, setRoles] = useState<RoleDTO[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    let cancelled = false;
    listRolesAction().then((result) => {
      if (!cancelled && result.ok) setRoles(result.data);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const update = (id: number, patch: Partial<EditorStep>) => setList((current) => current.map((step) => (step.id === id ? { ...step, ...patch } : step)));

  function save(event: FormEvent) {
    event.preventDefault();
    setError(null);
    const bad = list.find((step) => step.offset.trim() && !/^[+-]?\d+$/.test(step.offset.trim()));
    if (bad) {
      setError("Hạn bước là số ngày, ví dụ -5 hoặc 3");
      return;
    }
    startTransition(async () => {
      const result = await saveTaskTemplateAction({
        id: initial.id,
        expectedVersion: initial.version,
        name,
        shared,
        steps: list.map((step) => ({
          title: step.title,
          dueOffset: step.offset.trim() ? Number(step.offset) : null,
          roleId: step.roleId && step.roleId !== LEGACY_ROLE ? step.roleId : null,
          roleLabel: step.roleId === LEGACY_ROLE ? step.legacy : null,
        })),
      });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      onSaved(result.data.name, !initial.id);
    });
  }

  return (
    <form onSubmit={save} className="space-y-3 rounded-[12px] bg-zinc-50 p-3">
      <div className="flex flex-wrap items-center gap-3">
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Tên template, vd. Hợp đồng"
          aria-label="Tên template việc"
          className="tf-field !min-h-9 min-w-0 flex-1 text-sm"
          autoFocus
          required
        />
        <label className="flex shrink-0 items-center gap-1.5 text-xs font-medium text-zinc-600">
          <input type="checkbox" checked={shared} onChange={(event) => setShared(event.target.checked)} className="accent-brand-500" />
          Chia sẻ cho cả công ty
        </label>
      </div>

      <div className="rounded-[10px] bg-white ring-1 ring-zinc-200">
        <div className="flex items-center gap-2 border-b border-zinc-100 px-2 py-1.5 text-[11px] font-medium text-zinc-400">
          <span className="min-w-0 flex-1">Bước</span>
          <span className="w-24 shrink-0">Vai trò</span>
          <span className="w-16 shrink-0 text-right">Hạn (H±)</span>
          <span className="w-7 shrink-0" />
        </div>
        <ul>
          {list.map((step) => (
            <li key={step.id} className="flex items-center gap-2 border-b border-zinc-100 px-2 py-1 last:border-b-0">
              <input
                value={step.title}
                onChange={(event) => update(step.id, { title: event.target.value })}
                placeholder="Tên bước"
                aria-label="Tên bước"
                className="min-h-8 min-w-0 flex-1 bg-transparent text-sm text-zinc-800 outline-none placeholder:text-zinc-300"
              />
              <select
                value={step.roleId}
                onChange={(event) => update(step.id, { roleId: event.target.value })}
                aria-label="Vai trò phụ trách"
                className={`w-24 shrink-0 cursor-pointer truncate rounded-[6px] bg-zinc-50 px-1.5 py-1 text-xs outline-none focus:bg-white focus:ring-1 focus:ring-brand-300 ${step.roleId ? "text-zinc-700" : "text-zinc-400"}`}
              >
                <option value="">Vai trò</option>
                {roles
                  .filter((role) => role.active || role.id === step.roleId)
                  .map((role) => (
                    <option key={role.id} value={role.id}>
                      {role.name}
                    </option>
                  ))}
                {step.legacy && <option value={LEGACY_ROLE}>{step.legacy}</option>}
              </select>
              <input
                value={step.offset}
                onChange={(event) => update(step.id, { offset: event.target.value })}
                inputMode="numeric"
                placeholder="–"
                aria-label="Số ngày so với hạn việc"
                className="w-16 shrink-0 rounded-[6px] bg-zinc-50 px-2 py-1 text-right text-xs tabular-nums text-zinc-700 outline-none focus:bg-white focus:ring-1 focus:ring-brand-300"
              />
              <button
                type="button"
                onClick={() => setList((current) => current.filter((item) => item.id !== step.id))}
                disabled={list.length === 1}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[6px] text-zinc-300 hover:text-red-600 disabled:opacity-0"
                aria-label="Xoá bước"
              >
                <X size={13} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
        <button
          type="button"
          onClick={() => setList((current) => [...current, editorStep()])}
          className="flex w-full items-center gap-1.5 border-t border-zinc-100 px-2 py-2 text-xs font-medium text-zinc-500 hover:text-brand-700"
        >
          <Plus size={13} aria-hidden="true" />
          Thêm bước
        </button>
      </div>

      {error && <p className="text-xs font-medium text-red-600" role="alert">{error}</p>}

      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="tf-button-secondary !min-h-8 !px-3 !py-1 text-xs">Huỷ</button>
        <button type="submit" disabled={pending || !name.trim()} className="tf-button-primary !min-h-8 !px-3 !py-1 text-xs">
          {initial.id ? "Lưu thay đổi" : "Lưu template"}
        </button>
      </div>
    </form>
  );
}
