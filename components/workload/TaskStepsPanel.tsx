"use client";

import { useEffect, useMemo, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { CornerLeftUp, LayoutTemplate, ListChecks, Pencil, Plus, Trash2, UserRound, X } from "lucide-react";
import Avatar from "@/components/Avatar";
import { useInteraction } from "@/components/InteractionProvider";
import {
  addSubtaskAction,
  applyTaskTemplateAction,
  deleteChecklistItemAction,
  deleteTaskTemplateAction,
  getTaskStepsAction,
  getTaskTemplateAction,
  listTaskTemplatesAction,
  saveChecklistItemAction,
  saveTaskTemplateAction,
} from "@/app/actions/workloadTimeline";
import { STATUSES, type MemberDTO, type TaskDTO } from "@/lib/types";
import {
  TASK_STEP_KIND_LABELS,
  type ChecklistItemDTO,
  type TaskStepKind,
  type TaskStepsDTO,
  type TaskTemplateDTO,
  type TaskTemplateSummaryDTO,
  type WorkCalendarDTO,
} from "@/lib/workload/stageAContract";
import { diffDays, formatDayMonth, stepOffsetLabel, templateDate, todayVN } from "@/lib/workload/timelineDates";

type EditorStep = { id: number; title: string; kind: TaskStepKind; offset: string; role: string };
type EditorState = { id?: string; version?: number; name: string; shared: boolean; steps: EditorStep[] };
type Mode = { kind: "pick" } | { kind: "edit"; editor: EditorState } | null;

const STATUS_DOT: Record<string, string> = { TODO: "bg-zinc-300", IN_PROGRESS: "bg-blue-500", DONE: "bg-emerald-500" };

let editorSeq = 1;
const editorStep = (title = "", kind: TaskStepKind = "CHECKLIST", offset: number | null = null, role: string | null = null): EditorStep => ({
  id: editorSeq++,
  title,
  kind,
  offset: offset === null ? "" : String(offset),
  role: role ?? "",
});

const shortName = (name: string) => name.trim().split(/\s+/).pop() ?? name;

/** Ô chọn PIC gọn: avatar và tên ngắn, để trống hiện nhãn gợi ý (vai trò hoặc Theo việc). */
function PicSelect({
  value,
  members,
  placeholder,
  label,
  disabled,
  onChange,
}: {
  value: string | null;
  members: MemberDTO[];
  placeholder: string;
  label: string;
  disabled?: boolean;
  onChange: (userId: string | null) => void;
}) {
  const member = value ? members.find((item) => item.userId === value) : null;
  return (
    <span
      className={`relative inline-flex h-7 w-[118px] shrink-0 items-center gap-1.5 rounded-[6px] px-1.5 text-xs focus-within:ring-1 focus-within:ring-brand-300 ${
        disabled ? "" : "hover:bg-zinc-100"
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
      <span className={`min-w-0 truncate ${member ? "text-zinc-700" : "text-zinc-400"}`}>{member ? shortName(member.user.name) : placeholder}</span>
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

/** W-63: checklist và việc con của một việc, áp template việc và lưu thành template. */
export default function TaskStepsPanel({
  projectId,
  task,
  tasks,
  members,
  calendar,
  onOpenTask,
}: {
  projectId: string;
  task: TaskDTO;
  tasks: TaskDTO[];
  members: MemberDTO[];
  calendar: WorkCalendarDTO | null;
  onOpenTask: (taskId: string) => void;
}) {
  const router = useRouter();
  const { notify } = useInteraction();
  const [data, setData] = useState<TaskStepsDTO | null>(null);
  const [mode, setMode] = useState<Mode>(null);
  const [error, setError] = useState<string | null>(null);
  const [checkTitle, setCheckTitle] = useState("");
  const [subTitle, setSubTitle] = useState("");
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

  if (!data) {
    return error ? <p className="text-xs font-medium text-red-600">{error}</p> : null;
  }

  const isSubtask = Boolean(data.parentTaskId);
  const parent = data.parentTaskId ? taskById.get(data.parentTaskId) : null;
  const subtasks = data.subtasks.map((sub) => ({ ...sub, status: taskById.get(sub.taskId)?.status ?? sub.status, title: taskById.get(sub.taskId)?.title ?? sub.title }));
  const done = data.checklist.filter((item) => item.done).length + subtasks.filter((sub) => sub.status === "DONE").length;
  const total = data.checklist.length + subtasks.length;
  const today = todayVN();

  function refresh(next?: TaskStepsDTO) {
    if (next) setData(next);
    router.refresh();
  }

  function saveItem(item: ChecklistItemDTO, patch: Partial<Pick<ChecklistItemDTO, "done" | "title" | "assigneeId">>) {
    setError(null);
    const optimistic = { ...item, ...patch };
    setData((current) => current && { ...current, checklist: current.checklist.map((entry) => (entry.id === item.id ? optimistic : entry)) });
    startTransition(async () => {
      const result = await saveChecklistItemAction(projectId, {
        id: item.id,
        expectedVersion: item.version,
        taskId: task.id,
        title: optimistic.title,
        done: optimistic.done,
        dueOn: item.dueOn,
        assigneeId: optimistic.assigneeId,
      });
      if (!result.ok) {
        setError(result.message);
        setData((current) => current && { ...current, checklist: current.checklist.map((entry) => (entry.id === item.id ? item : entry)) });
        return;
      }
      setData((current) => current && { ...current, checklist: current.checklist.map((entry) => (entry.id === item.id ? result.data : entry)) });
      router.refresh();
    });
  }

  function removeItem(item: ChecklistItemDTO) {
    setError(null);
    startTransition(async () => {
      const result = await deleteChecklistItemAction(projectId, item.id, item.version);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setData((current) => current && { ...current, checklist: current.checklist.filter((entry) => entry.id !== item.id) });
      router.refresh();
    });
  }

  function addItem(event: FormEvent) {
    event.preventDefault();
    const title = checkTitle.trim();
    if (!title) return;
    setError(null);
    startTransition(async () => {
      const result = await saveChecklistItemAction(projectId, { taskId: task.id, title, done: false, dueOn: null, assigneeId: null });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setCheckTitle("");
      setData((current) => current && { ...current, checklist: [...current.checklist, result.data] });
      router.refresh();
    });
  }

  function addSub(event: FormEvent) {
    event.preventDefault();
    const title = subTitle.trim();
    if (!title) return;
    setError(null);
    startTransition(async () => {
      const result = await addSubtaskAction(projectId, task.id, title);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setSubTitle("");
      setData((current) => current && { ...current, subtasks: [...current.subtasks, result.data] });
      router.refresh();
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
        steps: [
          ...data!.checklist.map((item) => editorStep(item.title, "CHECKLIST", offsetOf(item.dueOn))),
          ...subtasks.map((sub) => editorStep(sub.title, "SUBTASK", offsetOf(sub.plannedEndOn))),
        ],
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
        {data.canEdit && mode === null && (
          <div className="flex items-center gap-1">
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
        <button type="button" onClick={() => onOpenTask(parent.id)} className="mb-3 inline-flex max-w-full items-center gap-1.5 text-xs text-zinc-500 hover:text-zinc-900">
          <CornerLeftUp size={13} aria-hidden="true" />
          <span className="truncate">Việc con của <span className="font-medium text-zinc-700">{parent.title}</span></span>
        </button>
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
          subtaskAllowed={!isSubtask}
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

      {mode === null && (
        <div className="space-y-4">
          <div>
            <ul className="space-y-0.5">
              {data.checklist.map((item) => {
                const late = Boolean(item.dueOn && !item.done && item.dueOn < today);
                return (
                  <li key={item.id} className="group/check flex min-h-8 items-center gap-2.5 rounded-[7px] px-1 hover:bg-zinc-50">
                    <input
                      type="checkbox"
                      checked={item.done}
                      disabled={!data.canEdit}
                      onChange={(event) => saveItem(item, { done: event.target.checked })}
                      aria-label={item.title}
                      className="h-4 w-4 shrink-0 accent-brand-500"
                    />
                    <span className={`min-w-0 flex-1 truncate text-sm ${item.done ? "text-zinc-400 line-through" : "text-zinc-800"}`}>{item.title}</span>
                    <PicSelect
                      value={item.assigneeId}
                      members={members}
                      placeholder="Theo việc"
                      label={`PIC của bước ${item.title}`}
                      disabled={!data.canEdit}
                      onChange={(assigneeId) => saveItem(item, { assigneeId })}
                    />
                    {item.dueOn && (
                      <span className={`shrink-0 text-xs tabular-nums ${late ? "rounded-[5px] bg-red-50 px-1 font-semibold text-red-700" : "text-zinc-400"}`}>
                        {formatDayMonth(item.dueOn)}
                      </span>
                    )}
                    {data.canEdit && (
                      <button
                        type="button"
                        onClick={() => removeItem(item)}
                        className="shrink-0 rounded-[5px] p-1 text-zinc-300 opacity-0 transition-opacity duration-150 hover:text-red-600 focus-visible:opacity-100 group-hover/check:opacity-100"
                        aria-label={`Xoá bước ${item.title}`}
                      >
                        <X size={13} aria-hidden="true" />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
            {data.canEdit && (
              <form onSubmit={addItem} className="mt-1 flex items-center gap-2.5 px-1">
                <Plus size={16} className="shrink-0 text-zinc-300" aria-hidden="true" />
                <input
                  value={checkTitle}
                  onChange={(event) => setCheckTitle(event.target.value)}
                  placeholder="Thêm bước"
                  aria-label="Thêm bước checklist"
                  disabled={pending}
                  className="min-h-8 min-w-0 flex-1 bg-transparent text-sm text-zinc-800 outline-none placeholder:text-zinc-400"
                />
              </form>
            )}
          </div>

          {!isSubtask && (subtasks.length > 0 || data.canEdit) && (
            <div>
              <h3 className="mb-1 text-xs font-medium text-zinc-500">Việc con{subtasks.length > 0 && ` · ${subtasks.length}`}</h3>
              <ul className="space-y-0.5">
                {subtasks.map((sub) => {
                  const assignee = sub.assigneeId ? memberById.get(sub.assigneeId) : null;
                  const status = STATUSES.find((item) => item.key === sub.status);
                  return (
                    <li key={sub.taskId}>
                      <button type="button" onClick={() => onOpenTask(sub.taskId)} className="flex min-h-8 w-full items-center gap-2.5 rounded-[7px] px-1 text-left hover:bg-zinc-50">
                        <span className={`h-2 w-2 shrink-0 rounded-full ${STATUS_DOT[sub.status] ?? "bg-zinc-300"}`} title={status?.label} aria-hidden="true" />
                        <span className={`min-w-0 flex-1 truncate text-sm ${sub.status === "DONE" ? "text-zinc-400 line-through" : "text-zinc-800"}`}>{sub.title}</span>
                        <span className="sr-only">{status?.label}</span>
                        {assignee && <Avatar id={assignee.userId} name={assignee.user.name} avatarUrl={assignee.user.avatarUrl} className="h-5 w-5 shrink-0 text-[9px]" />}
                        <span className="w-10 shrink-0 text-right text-xs tabular-nums text-zinc-400">{sub.plannedEndOn ? formatDayMonth(sub.plannedEndOn) : ""}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              {data.canEdit && (
                <form onSubmit={addSub} className="mt-1 flex items-center gap-2.5 px-1">
                  <Plus size={16} className="shrink-0 text-zinc-300" aria-hidden="true" />
                  <input
                    value={subTitle}
                    onChange={(event) => setSubTitle(event.target.value)}
                    placeholder="Thêm việc con"
                    aria-label="Thêm việc con"
                    disabled={pending}
                    className="min-h-8 min-w-0 flex-1 bg-transparent text-sm text-zinc-800 outline-none placeholder:text-zinc-400"
                  />
                </form>
              )}
            </div>
          )}
        </div>
      )}

      {error && <p className="mt-2 text-xs font-medium text-red-600" role="alert">{error}</p>}
    </section>
  );
}

function TemplatePicker({
  projectId,
  taskId,
  anchor,
  calendar,
  subtaskAllowed,
  members,
  onCancel,
  onEdit,
  onApplied,
}: {
  projectId: string;
  taskId: string;
  anchor: string | null;
  calendar: WorkCalendarDTO | null;
  subtaskAllowed: boolean;
  members: MemberDTO[];
  onCancel: () => void;
  onEdit: (editor: EditorState) => void;
  onApplied: (next: TaskStepsDTO, name: string, count: number) => void;
}) {
  const { notify } = useInteraction();
  const [templates, setTemplates] = useState<TaskTemplateSummaryDTO[] | null>(null);
  const [detail, setDetail] = useState<TaskTemplateDTO | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [assignees, setAssignees] = useState<Record<string, string | null>>({});
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const today = todayVN();
  const dateOf = (offset: number | null) => (offset !== null && anchor ? templateDate(anchor, offset, calendar).date : null);

  function choose(id: string) {
    setError(null);
    startTransition(async () => {
      const result = await getTaskTemplateAction(id);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setDetail(result.data);
      setAssignees({});
      // Bước đã qua hạn mặc định bỏ chọn, như việc đã qua ở template sự kiện W-55.
      const pastOrBlocked = (step: TaskTemplateDTO["steps"][number]) => {
        const date = dateOf(step.dueOffset);
        return (!subtaskAllowed && step.kind === "SUBTASK") || Boolean(date && date < today);
      };
      setSelected(new Set(result.data.steps.filter((step) => !pastOrBlocked(step)).map((step) => step.key)));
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function apply() {
    if (!detail) return;
    setError(null);
    startTransition(async () => {
      const result = await applyTaskTemplateAction(projectId, { taskId, templateId: detail.id, templateVersion: detail.version, stepKeys: [...selected], assignees });
      if (!result.ok) {
        setError(result.message);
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
                <span className="tabular-nums text-zinc-400">{item.checklistCount + item.subtaskCount}</span>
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
                          steps: detail.steps.map((step) => editorStep(step.title, step.kind, step.dueOffset, step.roleLabel)),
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
          <ul>
            {detail.steps.map((step) => {
              const blocked = step.kind === "SUBTASK" && !subtaskAllowed;
              const date = dateOf(step.dueOffset);
              const past = Boolean(date && date < today);
              return (
                <li key={step.key}>
                  <label className={`flex min-h-8 items-center gap-2.5 rounded-[7px] px-1 text-sm ${blocked ? "text-zinc-400" : "hover:bg-zinc-50"}`} title={blocked ? "Việc con không có việc con" : undefined}>
                    <input
                      type="checkbox"
                      checked={selected.has(step.key)}
                      disabled={blocked}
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
                    {step.kind === "SUBTASK" && <span className="tf-badge shrink-0 bg-blue-50 text-blue-700">{TASK_STEP_KIND_LABELS.SUBTASK}</span>}
                    <PicSelect
                      value={assignees[step.key] ?? null}
                      members={members}
                      placeholder={step.roleLabel ?? "Theo việc"}
                      label={`PIC của bước ${step.title}`}
                      disabled={blocked}
                      onChange={(userId) => setAssignees((current) => ({ ...current, [step.key]: userId }))}
                    />
                    {past && <span className="shrink-0 text-xs text-zinc-400">đã qua</span>}
                    <span className="w-10 shrink-0 text-right text-xs tabular-nums text-zinc-400">{step.dueOffset !== null ? stepOffsetLabel(step.dueOffset) : ""}</span>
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
        <button type="button" onClick={apply} disabled={!detail || !selected.size || pending} className="tf-button-primary !min-h-8 !px-3 !py-1 text-xs">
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
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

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
          kind: step.kind,
          dueOffset: step.offset.trim() ? Number(step.offset) : null,
          roleLabel: step.role.trim() || null,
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
          <span className="w-[96px] shrink-0">Dạng</span>
          <span className="min-w-0 flex-1">Bước</span>
          <span className="w-24 shrink-0">Vai trò</span>
          <span className="w-16 shrink-0 text-right">Hạn (H±)</span>
          <span className="w-7 shrink-0" />
        </div>
        <ul>
          {list.map((step) => (
            <li key={step.id} className="flex items-center gap-2 border-b border-zinc-100 px-2 py-1 last:border-b-0">
              <select
                value={step.kind}
                onChange={(event) => update(step.id, { kind: event.target.value as TaskStepKind })}
                aria-label="Dạng bước"
                className="w-[96px] shrink-0 rounded-[6px] bg-transparent py-1 text-xs text-zinc-700 outline-none hover:bg-zinc-50"
              >
                <option value="CHECKLIST">{TASK_STEP_KIND_LABELS.CHECKLIST}</option>
                <option value="SUBTASK">{TASK_STEP_KIND_LABELS.SUBTASK}</option>
              </select>
              <input
                value={step.title}
                onChange={(event) => update(step.id, { title: event.target.value })}
                placeholder="Tên bước"
                aria-label="Tên bước"
                className="min-h-8 min-w-0 flex-1 bg-transparent text-sm text-zinc-800 outline-none placeholder:text-zinc-300"
              />
              <input
                value={step.role}
                onChange={(event) => update(step.id, { role: event.target.value })}
                placeholder="Vai trò"
                aria-label="Vai trò phụ trách"
                className="w-24 shrink-0 rounded-[6px] bg-zinc-50 px-2 py-1 text-xs text-zinc-700 outline-none placeholder:text-zinc-300 focus:bg-white focus:ring-1 focus:ring-brand-300"
              />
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
