"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Trash2, X } from "lucide-react";
import { useInteraction } from "@/components/InteractionProvider";
import {
  applyTemplateAction,
  deleteTemplateAction,
  listTemplatesAction,
  previewTemplateAction,
  saveTemplateAction,
} from "@/app/actions/workloadTimeline";
import {
  EVENT_TEMPLATE_KIND_LABELS,
  type EventTemplateKind,
  type ISODate,
  type ProjectTimelineDTO,
  type TemplateDraftDTO,
  type TimelineTemplateSummaryDTO,
} from "@/lib/workload/stageAContract";
import { countdownLabel, formatDayMonth, offsetLabel, pickEventDate } from "@/lib/workload/timelineDates";

export type TemplateMode = "apply" | "save";

/** W-55: tạo việc từ template neo ngày sự kiện, hoặc lưu dự án đang làm thành template. */
export default function TemplateDialog({
  projectId,
  timeline,
  mode,
  onClose,
  onApplied,
}: {
  projectId: string;
  timeline: ProjectTimelineDTO;
  mode: TemplateMode;
  onClose: () => void;
  onApplied?: (taskIds: string[]) => void;
}) {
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

  return (
    <div className="fixed inset-0 z-[70] flex justify-end bg-zinc-950/20" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="template-dialog-title"
        className={`tf-popover-enter flex h-full w-full flex-col bg-white shadow-xl outline-none ${mode === "apply" ? "max-w-[560px]" : "max-w-[440px]"}`}
      >
        <header className="flex items-center justify-between border-b border-zinc-200 px-5 py-4">
          <h2 id="template-dialog-title" className="text-base font-semibold text-zinc-950">
            {mode === "apply" ? "Tạo việc từ template" : "Lưu thành template"}
          </h2>
          <button type="button" onClick={onClose} className="tf-icon-button" aria-label="Đóng">
            <X size={16} aria-hidden="true" />
          </button>
        </header>
        {mode === "apply" ? (
          <ApplyPanel projectId={projectId} timeline={timeline} onClose={onClose} onApplied={onApplied} />
        ) : (
          <SavePanel projectId={projectId} onClose={onClose} />
        )}
      </div>
    </div>
  );
}

function ApplyPanel({
  projectId,
  timeline,
  onClose,
  onApplied,
}: {
  projectId: string;
  timeline: ProjectTimelineDTO;
  onClose: () => void;
  onApplied?: (taskIds: string[]) => void;
}) {
  const router = useRouter();
  const { notify } = useInteraction();
  const [templates, setTemplates] = useState<TimelineTemplateSummaryDTO[] | null>(null);
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [eventDate, setEventDate] = useState<ISODate>(
    () => pickEventDate(timeline.asOf, timeline.milestones.filter((m) => m.isEventDay).map((m) => m.onDate)) ?? "",
  );
  const [previewRevision, refreshPreview] = useState(0);
  const applyAttempt = useRef<{ key: string; requestId: string } | null>(null);
  const [draft, setDraft] = useState<TemplateDraftDTO | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [loading, startLoading] = useTransition();
  const [applying, startApplying] = useTransition();

  function loadTemplates(keep?: string | null) {
    startLoading(async () => {
      const result = await listTemplatesAction();
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setTemplates(result.data);
      setTemplateId((current) => {
        const wanted = keep === undefined ? current : keep;
        return result.data.some((t) => t.id === wanted) ? wanted : result.data[0]?.id ?? null;
      });
    });
  }

  useEffect(() => {
    loadTemplates();
  }, []);

  useEffect(() => {
    if (!templateId || !eventDate) return;
    let cancelled = false;
    startLoading(async () => {
      const result = await previewTemplateAction(projectId, templateId, eventDate);
      if (cancelled) return;
      if (!result.ok) {
        setError(result.message);
        setDraft(null);
        return;
      }
      setError(null);
      setDraft(result.data);
      setSelected(new Set(result.data.tasks.filter((task) => !task.inPast).map((task) => task.key)));
    });
    return () => {
      cancelled = true;
    };
  }, [projectId, templateId, eventDate, previewRevision]);

  const template = templates?.find((item) => item.id === templateId) ?? null;
  const sections = useMemo(() => {
    if (!draft) return [];
    const byGroup = draft.groups.map((group) => ({
      key: group.key,
      name: group.name,
      reused: draft.reusedGroupNames.includes(group.name),
      tasks: draft.tasks.filter((task) => task.groupKey === group.key),
    }));
    const loose = draft.tasks.filter((task) => !task.groupKey || !draft.groups.some((group) => group.key === task.groupKey));
    return [...byGroup, ...(loose.length ? [{ key: "none", name: "Chưa xếp nhóm", reused: false, tasks: loose }] : [])].filter((section) => section.tasks.length);
  }, [draft]);

  const allChecked = Boolean(draft && draft.tasks.length && selected.size === draft.tasks.length);

  function toggle(keys: string[], on: boolean) {
    setSelected((current) => {
      const next = new Set(current);
      keys.forEach((key) => (on ? next.add(key) : next.delete(key)));
      return next;
    });
  }

  function apply() {
    if (!template || !draft || draft.templateId !== templateId || draft.eventDate !== eventDate || !selected.size) return;
    const taskKeys = [...selected].sort();
    const key = JSON.stringify([projectId, templateId, eventDate, draft.templateVersion, draft.calendarFingerprint, taskKeys]);
    if (applyAttempt.current?.key !== key) applyAttempt.current = { key, requestId: crypto.randomUUID() };
    const { requestId } = applyAttempt.current;
    setError(null);
    startApplying(async () => {
      const result = await applyTemplateAction({
        projectId,
        templateId: template.id,
        templateVersion: draft.templateVersion,
        calendarFingerprint: draft.calendarFingerprint,
        requestId,
        eventDate,
        taskKeys,
      });
      if (!result.ok) {
        setError(result.message);
        if (result.code === "STALE") {
          setDraft(null);
          refreshPreview((current) => current + 1);
        }
        return;
      }
      notify(`Đã tạo ${result.data.createdTaskIds.length} việc từ "${template.name}"`);
      onApplied?.(result.data.createdTaskIds);
      router.refresh();
      onClose();
    });
  }

  function remove(item: TimelineTemplateSummaryDTO) {
    startLoading(async () => {
      const result = await deleteTemplateAction(item.id, item.version);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setConfirmDelete(null);
      notify(`Đã xoá template "${item.name}"`);
      loadTemplates(templateId === item.id ? null : templateId);
    });
  }

  return (
    <>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
        <section className="space-y-2" aria-labelledby="tpl-list">
          <h3 id="tpl-list" className="text-xs font-semibold text-zinc-500">Template</h3>
          {templates === null ? (
            <p className="py-6 text-center text-sm text-zinc-400">Đang tải…</p>
          ) : templates.length === 0 ? (
            <p className="py-6 text-center text-sm text-zinc-400">Chưa có template nào</p>
          ) : (
            <ul className="space-y-1.5" role="radiogroup" aria-label="Chọn template">
              {templates.map((item) => {
                const active = item.id === templateId;
                return (
                  <li key={item.id}>
                    <div
                      className={`flex items-center gap-3 rounded-[12px] border px-3 py-2.5 transition-colors duration-150 ${
                        active ? "border-brand-400 bg-brand-50" : "border-zinc-200 hover:border-zinc-300"
                      }`}
                    >
                      <button
                        type="button"
                        role="radio"
                        aria-checked={active}
                        onClick={() => setTemplateId(item.id)}
                        className="min-w-0 flex-1 text-left outline-none focus-visible:underline"
                      >
                        <span className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium text-zinc-900">{item.name}</span>
                          {item.isMine && !item.shared && <span className="tf-badge bg-zinc-100 text-zinc-600">Riêng tư</span>}
                        </span>
                        <span className="mt-0.5 block truncate text-xs text-zinc-500">
                          {EVENT_TEMPLATE_KIND_LABELS[item.kind]} · {item.taskCount} việc
                          {item.span && ` · ${offsetLabel(item.span[0])} → ${offsetLabel(item.span[1])}`} · {item.isMine ? "Của bạn" : item.ownerName}
                        </span>
                      </button>
                      {item.canEdit &&
                        (confirmDelete === item.id ? (
                          <span className="flex shrink-0 items-center gap-1.5 text-xs">
                            <button type="button" onClick={() => setConfirmDelete(null)} className="font-medium text-zinc-500 hover:text-zinc-900">
                              Huỷ
                            </button>
                            <button type="button" onClick={() => remove(item)} className="font-semibold text-red-600 hover:text-red-700">
                              Xoá
                            </button>
                          </span>
                        ) : (
                          <button type="button" onClick={() => setConfirmDelete(item.id)} className="tf-icon-button shrink-0" aria-label={`Xoá template ${item.name}`}>
                            <Trash2 size={15} aria-hidden="true" />
                          </button>
                        ))}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <label className="block">
          <span className="tf-label">Ngày sự kiện</span>
          <span className="flex items-center gap-3">
            <input type="date" value={eventDate} onChange={(event) => setEventDate(event.target.value)} className="tf-field !min-h-9 !w-44 text-sm" required />
            {eventDate && <span className="text-sm font-semibold tabular-nums text-zinc-700">{countdownLabel(timeline.asOf, eventDate)}</span>}
          </span>
        </label>

        {draft && template && (
          <section className="space-y-3" aria-labelledby="tpl-preview" aria-busy={loading}>
            <div className="flex items-center justify-between">
              <h3 id="tpl-preview" className="text-xs font-semibold text-zinc-500">
                Việc sẽ tạo · {selected.size}/{draft.tasks.length}
              </h3>
              <label className="flex items-center gap-1.5 text-xs font-medium text-zinc-600">
                <input type="checkbox" checked={allChecked} onChange={(event) => toggle(draft.tasks.map((task) => task.key), event.target.checked)} />
                Chọn tất cả
              </label>
            </div>
            {sections.map((section) => (
              <div key={section.key} className="space-y-0.5">
                <p className="flex items-center gap-2 pb-1 text-sm font-semibold text-zinc-800">
                  {section.name}
                  {section.reused && <span className="text-xs font-normal text-zinc-400">dùng nhóm đã có</span>}
                </p>
                {section.tasks.map((task) => (
                  <label key={task.key} className="flex items-center gap-2.5 rounded-[8px] px-1 py-1.5 text-sm hover:bg-zinc-50">
                    <input type="checkbox" checked={selected.has(task.key)} onChange={(event) => toggle([task.key], event.target.checked)} />
                    <span className={`min-w-0 flex-1 truncate ${task.inPast ? "text-zinc-400" : "text-zinc-800"}`}>{task.title}</span>
                    {task.taskTemplate && (
                      <span className="tf-badge shrink-0 bg-brand-50 text-brand-700" title={`Template việc: ${task.taskTemplate.name}`}>
                        {task.taskTemplate.stepCount} bước
                      </span>
                    )}
                    {task.inPast && <span className="shrink-0 text-xs text-zinc-400">đã qua</span>}
                    <span className="w-12 shrink-0 text-right text-xs tabular-nums text-zinc-400">{offsetLabel(task.startOffset)}</span>
                    <span
                      className="w-[92px] shrink-0 text-right text-xs tabular-nums text-zinc-600"
                      title={task.shifted ? "Đã lùi về ngày làm việc trước ngày nghỉ" : undefined}
                    >
                      {task.plannedStartOn === task.plannedEndOn
                        ? formatDayMonth(task.plannedStartOn)
                        : `${formatDayMonth(task.plannedStartOn)} – ${formatDayMonth(task.plannedEndOn)}`}
                    </span>
                  </label>
                ))}
              </div>
            ))}
            {draft.milestones.length > 0 && (
              <p className="border-t border-zinc-100 pt-3 text-xs text-zinc-500">
                Mốc: {draft.milestones.map((milestone) => `${milestone.title} ${formatDayMonth(milestone.onDate)}`).join(" · ")}
              </p>
            )}
          </section>
        )}
      </div>

      <footer className="border-t border-zinc-200 px-5 py-3">
        {error && (
          <p className="mb-2 text-xs font-medium text-red-600" role="alert">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="tf-button-secondary !min-h-9 !px-3 !py-1.5 text-sm">
            Huỷ
          </button>
          <button
            type="button"
            onClick={apply}
            disabled={!draft || !selected.size || applying || loading || !timeline.canEditStructure}
            className="tf-button-primary !min-h-9 !px-3 !py-1.5 text-sm"
          >
            {applying ? "Đang tạo…" : `Tạo ${selected.size} việc`}
          </button>
        </div>
      </footer>
    </>
  );
}

function SavePanel({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const { notify } = useInteraction();
  const [name, setName] = useState("");
  const [kind, setKind] = useState<EventTemplateKind>("GALA");
  const [shared, setShared] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();

  function save(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    startSaving(async () => {
      const result = await saveTemplateAction({ projectId, name, kind, shared });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      notify(`Đã lưu template "${result.data.name}" · ${result.data.taskCount} việc`);
      onClose();
    });
  }

  return (
    <form onSubmit={save} className="flex min-h-0 flex-1 flex-col">
      <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
        <label className="block">
          <span className="tf-label">Tên template</span>
          <input autoFocus value={name} onChange={(event) => setName(event.target.value)} className="tf-field !min-h-9 text-sm" placeholder="Gala dinner 300 khách" required />
        </label>
        <label className="block">
          <span className="tf-label">Loại sự kiện</span>
          <select value={kind} onChange={(event) => setKind(event.target.value as EventTemplateKind)} className="tf-field !min-h-9 bg-white text-sm">
            {(Object.keys(EVENT_TEMPLATE_KIND_LABELS) as EventTemplateKind[]).map((key) => (
              <option key={key} value={key}>
                {EVENT_TEMPLATE_KIND_LABELS[key]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 text-sm text-zinc-700">
          <input type="checkbox" checked={shared} onChange={(event) => setShared(event.target.checked)} />
          Chia sẻ cho cả công ty
        </label>
      </div>
      <footer className="border-t border-zinc-200 px-5 py-3">
        {error && (
          <p className="mb-2 text-xs font-medium text-red-600" role="alert">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="tf-button-secondary !min-h-9 !px-3 !py-1.5 text-sm">
            Huỷ
          </button>
          <button type="submit" disabled={saving || !name.trim()} className="tf-button-primary !min-h-9 !px-3 !py-1.5 text-sm">
            {saving ? "Đang lưu…" : "Lưu template"}
          </button>
        </div>
      </footer>
    </form>
  );
}
