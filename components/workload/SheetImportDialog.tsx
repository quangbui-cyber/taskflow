"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, ExternalLink, X } from "lucide-react";
import { useInteraction } from "@/components/InteractionProvider";
import { applySheetImportAction, getSheetLinkAction, previewSheetImportAction, type SheetLinkSummary } from "@/app/actions/sheetImport";
import { COLUMN_FIELDS, type MasterfileColumnMap } from "@/lib/sheets/masterfile";
import type { SheetImportPreviewDTO, SheetPreviewTask } from "@/lib/sheets/masterfileImport";
import { formatRange } from "@/lib/workload/timelineDates";

const COLUMN_LABELS: Record<(typeof COLUMN_FIELDS)[number], string> = {
  key: "Mã liên kết", code: "STT", title: "Task", details: "Chi tiết", party: "Bên phụ trách",
  person: "Người phụ trách", status: "Trạng thái", start: "Bắt đầu", end: "Kết thúc",
};
const STATUS_LABELS: Record<SheetPreviewTask["status"], string> = { TODO: "Chưa làm", IN_PROGRESS: "Đang làm", DONE: "Xong" };

/** Bước 1 đồng bộ Master File: dán link Google Sheet, xem trước, nhập việc mới vào Gantt. */
export default function SheetImportDialog({
  projectId,
  onClose,
  onImported,
}: {
  projectId: string;
  onClose: () => void;
  onImported?: (taskIds: string[]) => void;
}) {
  const router = useRouter();
  const { notify } = useInteraction();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [link, setLink] = useState<SheetLinkSummary | undefined>(undefined);
  const [url, setUrl] = useState("");
  const [tabGid, setTabGid] = useState<number | null>(null);
  const [columns, setColumns] = useState<MasterfileColumnMap | null>(null);
  const [showColumns, setShowColumns] = useState(false);
  const [preview, setPreview] = useState<SheetImportPreviewDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const attempt = useRef<{ fingerprint: string; requestId: string } | null>(null);
  const [loading, startLoading] = useTransition();
  const [applying, startApplying] = useTransition();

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

  useEffect(() => {
    let cancelled = false;
    getSheetLinkAction(projectId).then((result) => {
      if (cancelled) return;
      const current = result.ok ? result.data : null;
      setLink(current);
      if (current) {
        setUrl(current.url);
        load(current.url, null, null);
      }
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  function load(nextUrl = url, nextTab = tabGid, nextColumns = columns) {
    if (!nextUrl.trim()) return;
    setError(null);
    startLoading(async () => {
      const result = await previewSheetImportAction({
        projectId, url: nextUrl.trim(), tabGid: nextTab, columnMap: nextColumns ?? undefined,
      });
      if (!result.ok) {
        setPreview(null);
        setError(result.message);
        return;
      }
      setPreview(result.data);
      setTabGid(result.data.tabGid);
      setColumns(result.data.columnMap);
    });
  }

  const sections = useMemo(() => {
    if (!preview) return [];
    const depth = new Map<string, number>();
    for (const group of preview.groups) depth.set(group.ref, group.parentRef ? (depth.get(group.parentRef) ?? 0) + 1 : 0);
    const loose = preview.tasks.filter((task) => !task.groupRef);
    return [
      ...(loose.length ? [{ key: "none", code: "", name: "Chưa xếp nhóm", depth: 0, state: "NEW" as const, tasks: loose }] : []),
      ...preview.groups.map((group) => ({
        key: group.ref, code: group.code, name: group.name, depth: depth.get(group.ref) ?? 0, state: group.state,
        tasks: preview.tasks.filter((task) => task.groupRef === group.ref),
      })),
    ];
  }, [preview]);

  const blocking = preview?.issues.filter((issue) => issue.level === "error") ?? [];
  const warnings = preview?.issues.filter((issue) => issue.level === "warning") ?? [];
  const canImport = !!preview && (preview.counts.newTasks > 0 || preview.counts.newGroups > 0);

  function apply() {
    if (!preview || !canImport) return;
    if (attempt.current?.fingerprint !== preview.fingerprint) attempt.current = { fingerprint: preview.fingerprint, requestId: crypto.randomUUID() };
    const { requestId } = attempt.current;
    setError(null);
    startApplying(async () => {
      const result = await applySheetImportAction({
        projectId, url: url.trim(), tabGid: preview.tabGid, columnMap: preview.columnMap, fingerprint: preview.fingerprint, requestId,
      });
      if (!result.ok) {
        setError(result.message);
        if (result.code === "STALE") load();
        return;
      }
      notify(`Đã nhập ${result.data.createdTaskIds.length} việc từ "${preview.spreadsheetTitle}"`);
      onImported?.(result.data.createdTaskIds);
      router.refresh();
      onClose();
    });
  }

  return (
    <div className="fixed inset-0 z-[70] flex justify-end bg-zinc-950/20" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="sheet-import-title"
        className="tf-popover-enter flex h-full w-full max-w-[640px] flex-col bg-white shadow-xl outline-none"
      >
        <header className="flex items-center justify-between border-b border-zinc-200 px-5 py-4">
          <h2 id="sheet-import-title" className="text-base font-semibold text-zinc-950">Nhập từ Google Sheet</h2>
          <button type="button" onClick={onClose} className="tf-icon-button" aria-label="Đóng">
            <X size={16} aria-hidden="true" />
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
          <form
            className="flex items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              load();
            }}
          >
            <label className="min-w-0 flex-1">
              <span className="tf-label">Link Master File</span>
              <input
                type="url"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                readOnly={!!link}
                placeholder="https://docs.google.com/spreadsheets/d/…"
                className="tf-field !min-h-9 w-full text-sm read-only:bg-zinc-50 read-only:text-zinc-600"
                required
              />
            </label>
            <button type="submit" disabled={loading || !url.trim()} className="tf-button-secondary !min-h-9 shrink-0 text-sm">
              {loading ? "Đang đọc…" : preview ? "Đọc lại" : "Xem trước"}
            </button>
          </form>

          {error && (
            <p role="alert" className="rounded-[12px] bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
          )}

          {preview && (
            <section className="space-y-4" aria-busy={loading}>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <a
                  href={`https://docs.google.com/spreadsheets/d/${preview.spreadsheetId}/edit#gid=${preview.tabGid}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex min-w-0 items-center gap-1.5 text-sm font-semibold text-zinc-900 hover:text-brand-700"
                >
                  <span className="truncate">{preview.spreadsheetTitle}</span>
                  <ExternalLink size={13} aria-hidden="true" className="shrink-0" />
                </a>
                {preview.tabs.length > 1 && !preview.linkedToProject ? (
                  <select
                    value={preview.tabGid}
                    onChange={(event) => {
                      const gid = Number(event.target.value);
                      setTabGid(gid);
                      load(url, gid, columns);
                    }}
                    aria-label="Tab"
                    className="tf-field !min-h-8 !w-auto !py-0 text-sm"
                  >
                    {preview.tabs.map((tab) => <option key={tab.gid} value={tab.gid}>{tab.title}</option>)}
                  </select>
                ) : (
                  <span className="tf-badge bg-zinc-100 text-zinc-600">{preview.tabTitle}</span>
                )}
                <button
                  type="button"
                  onClick={() => setShowColumns((value) => !value)}
                  aria-expanded={showColumns}
                  className="ml-auto text-xs font-medium text-zinc-500 hover:text-zinc-900"
                >
                  Cột
                </button>
              </div>

              {showColumns && columns && (
                <form
                  className="grid grid-cols-3 gap-2 rounded-[14px] bg-zinc-50 p-3"
                  onSubmit={(event) => {
                    event.preventDefault();
                    load(url, tabGid, columns);
                  }}
                >
                  {COLUMN_FIELDS.map((field) => (
                    <label key={field} className="flex items-center justify-between gap-2 text-xs text-zinc-600">
                      {COLUMN_LABELS[field]}
                      <input
                        value={columns[field]}
                        onChange={(event) => setColumns({ ...columns, [field]: event.target.value.toUpperCase() })}
                        maxLength={2}
                        disabled={field === "key" && preview.linkedToProject}
                        aria-label={`Cột ${COLUMN_LABELS[field]}`}
                        className="tf-field !min-h-7 !w-12 !px-2 !py-0 text-center text-xs uppercase disabled:opacity-60"
                      />
                    </label>
                  ))}
                  <button type="submit" disabled={loading} className="tf-button-secondary col-span-3 !min-h-8 justify-self-end text-xs">
                    Áp dụng
                  </button>
                </form>
              )}

              <dl className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
                <Stat label="Việc mới" value={preview.counts.newTasks} strong />
                {preview.counts.linkedTasks > 0 && <Stat label="Đã nhập" value={preview.counts.linkedTasks} />}
                <Stat label="Nhóm mới" value={preview.counts.newGroups} />
                {preview.counts.clientTasks > 0 && <Stat label="Việc phía khách" value={preview.counts.clientTasks} />}
                {preview.counts.unassigned > 0 && <Stat label="Chưa có người" value={preview.counts.unassigned} />}
                {preview.eventDate && (
                  <div className="flex gap-1.5">
                    <dt className="text-zinc-500">Ngày sự kiện</dt>
                    <dd className="font-medium tabular-nums text-zinc-900">
                      {preview.eventDate.split("-").reverse().join("/")}
                      {!preview.eventMilestoneExists && <span className="ml-1.5 font-normal text-brand-700">+ mốc</span>}
                    </dd>
                  </div>
                )}
              </dl>

              {(blocking.length > 0 || warnings.length > 0) && (
                <details className="rounded-[12px] bg-amber-50 px-3 py-2 text-sm text-amber-900" open={blocking.length > 0}>
                  <summary className="flex cursor-pointer list-none items-center gap-1.5 font-medium">
                    <AlertTriangle size={14} aria-hidden="true" />
                    {blocking.length > 0 && `${blocking.length} dòng bị bỏ qua`}
                    {blocking.length > 0 && warnings.length > 0 && " · "}
                    {warnings.length > 0 && `${warnings.length} cảnh báo`}
                  </summary>
                  <ul className="mt-2 space-y-1 text-xs">
                    {[...blocking, ...warnings].map((issue, index) => (
                      <li key={index} className={issue.level === "error" ? "text-red-700" : undefined}>
                        {issue.row ? <span className="mr-1.5 tabular-nums text-amber-700">Dòng {issue.row}</span> : null}
                        {issue.message}
                      </li>
                    ))}
                  </ul>
                </details>
              )}

              <div className="space-y-3">
                {sections.map((section) => (
                  <div key={section.key} style={{ paddingLeft: section.depth * 16 }}>
                    <p className={`flex items-baseline gap-2 pb-1 ${section.depth ? "text-sm font-semibold text-zinc-800" : "text-sm font-bold text-zinc-950"}`}>
                      {section.code && <span className="tabular-nums text-zinc-400">{section.code}</span>}
                      <span className="min-w-0 truncate">{section.name}</span>
                      {section.state === "REUSE" && <span className="shrink-0 text-xs font-normal text-zinc-400">dùng nhóm đã có</span>}
                      {section.state === "LINKED" && <span className="shrink-0 text-xs font-normal text-zinc-400">đã nhập</span>}
                    </p>
                    {section.tasks.length > 0 && (
                      <ul className="divide-y divide-zinc-100">
                        {section.tasks.map((task) => <TaskLine key={task.ref} task={task} />)}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>

        <footer className="flex items-center justify-end gap-2 border-t border-zinc-200 px-5 py-3">
          <button type="button" onClick={onClose} className="tf-button-secondary !min-h-9 text-sm">Huỷ</button>
          <button type="button" onClick={apply} disabled={!canImport || loading || applying} className="tf-button-primary !min-h-9 text-sm">
            {applying ? "Đang nhập…" : preview && !canImport ? "Không có việc mới" : `Nhập ${preview?.counts.newTasks ?? ""} việc`}
          </button>
        </footer>
      </div>
    </div>
  );
}

function Stat({ label, value, strong }: { label: string; value: number; strong?: boolean }) {
  return (
    <div className="flex gap-1.5">
      <dt className="text-zinc-500">{label}</dt>
      <dd className={`tabular-nums ${strong ? "font-semibold text-zinc-950" : "font-medium text-zinc-900"}`}>{value}</dd>
    </div>
  );
}

function TaskLine({ task }: { task: SheetPreviewTask }) {
  const linked = task.state === "LINKED";
  return (
    <li className={`flex items-center gap-2 py-1.5 text-sm sm:gap-3 ${linked ? "text-zinc-400" : "text-zinc-800"}`}>
      <span className="min-w-0 flex-1 truncate">{task.title}</span>
      {task.isClient && <span className="hidden shrink-0 sm:inline"><span className="tf-badge bg-sky-50 text-sky-700">{task.partyLabel ?? "Khách"}</span></span>}
      <span className={`w-20 shrink-0 truncate text-xs sm:w-28 ${linked ? "" : task.assigneeName ? "text-zinc-600" : task.personName ? "text-amber-700" : "text-zinc-400"}`}>
        {linked ? "Đã nhập" : task.assigneeName ?? task.personName ?? "—"}
      </span>
      <span className="hidden w-16 shrink-0 text-xs text-zinc-500 sm:block">{STATUS_LABELS[task.status]}</span>
      <span className="w-20 shrink-0 text-right text-xs tabular-nums text-zinc-500 sm:w-24">{formatRange(task.start, task.end)}</span>
    </li>
  );
}
