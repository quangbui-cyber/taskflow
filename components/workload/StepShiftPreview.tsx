"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { AlertTriangle, ArrowRight } from "lucide-react";
import { previewShiftStepsAction, shiftStepsAction } from "@/app/actions/workloadTimeline";
import type { StepShiftDTO, StepShiftPreviewDTO } from "@/lib/workload/stageAContract";
import { formatDayMonth, isoToDateVN } from "@/lib/workload/timelineDates";

const dayOf = (side: StepShiftDTO["from"]) => side.plannedEndOn ?? (side.dueDate ? isoToDateVN(side.dueDate) : null);

/** W-64: xem trước dời các bước khi đổi hạn cam kết việc cha. Xác nhận thì dời, huỷ thì bỏ cả lần dời. */
export default function StepShiftPreview({
  projectId,
  parentTaskId,
  newDueDate,
  onConfirmed,
  onCancel,
}: {
  projectId: string;
  parentTaskId: string;
  /** Timestamp ISO hạn cam kết mới. */
  newDueDate: string;
  onConfirmed: (result: { taskUpdatedAt: string; parentStartDate: string | null; toDueDate: string }) => void;
  onCancel: () => void;
}) {
  const [preview, setPreview] = useState<StepShiftPreviewDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const previewRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    previewRef.current?.focus();
  }, []);

  useEffect(() => {
    let cancelled = false;
    previewShiftStepsAction(parentTaskId, newDueDate).then((result) => {
      if (cancelled) return;
      if (result.ok) setPreview(result.data);
      else setError(result.message);
    });
    return () => {
      cancelled = true;
    };
  }, [parentTaskId, newDueDate]);

  function confirm() {
    setError(null);
    startTransition(async () => {
      const result = await shiftStepsAction(projectId, parentTaskId, newDueDate);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      onConfirmed(result.data);
    });
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !pending) {
        event.preventDefault();
        onCancel();
      }
      if (event.key === "Tab") {
        const buttons = [cancelRef.current, confirmRef.current].filter((node) => node && !node.disabled);
        const active = document.activeElement;
        const first = buttons[0];
        const last = buttons.at(-1);
        if (!buttons.some((button) => button === active) || active === (event.shiftKey ? first : last)) {
          event.preventDefault();
          ((event.shiftKey ? last : first) ?? previewRef.current)?.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [pending, onCancel]);

  const conflictCount = preview?.moves.filter((move) => move.conflicts.length > 0).length ?? 0;

  return (
    <div
      data-floating-layer
      data-open="true"
      className="tf-overlay-enter fixed inset-0 z-50 flex items-end justify-center bg-zinc-950/25 sm:items-center sm:p-4"
      onClick={(event) => {
        event.stopPropagation();
        if (!pending) onCancel();
      }}
    >
      <div
        ref={previewRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="step-shift-title"
        onClick={(event) => event.stopPropagation()}
        className="tf-popover-enter flex max-h-[80vh] w-full max-w-md flex-col rounded-t-[16px] bg-white shadow-lg sm:rounded-[16px]"
      >
        <div className="flex items-baseline justify-between gap-3 px-5 pb-2 pt-4">
          <h2 id="step-shift-title" className="text-sm font-semibold text-zinc-900">Dời các bước</h2>
          {preview && preview.deltaDays !== 0 && (
            <span className="text-xs tabular-nums text-zinc-500">
              {preview.deltaDays > 0 ? "+" : ""}
              {preview.deltaDays} ngày
            </span>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-3">
          {!preview && !error && <p className="py-6 text-center text-sm text-zinc-400">Đang tải…</p>}
          {preview && preview.moves.length === 0 && <p className="py-6 text-center text-sm text-zinc-400">Không có bước nào cần dời</p>}
          {preview && preview.moves.length > 0 && (
            <ul className="pb-2">
              {preview.moves.map((move) => {
                const from = dayOf(move.from);
                const to = dayOf(move.to);
                return (
                  <li key={move.taskId} className="rounded-[8px] px-2 py-1.5">
                    <div className="flex items-center gap-2 text-sm">
                      <span className="min-w-0 flex-1 truncate text-zinc-800">{move.title}</span>
                      <span className="shrink-0 text-xs tabular-nums text-zinc-400">{from ? formatDayMonth(from) : "–"}</span>
                      <ArrowRight size={12} className="shrink-0 text-zinc-300" aria-hidden="true" />
                      <span className={`w-11 shrink-0 text-right text-xs font-medium tabular-nums ${move.conflicts.length ? "text-amber-700" : "text-zinc-700"}`}>
                        {to ? formatDayMonth(to) : "–"}
                      </span>
                    </div>
                    {move.conflicts.map((conflict, index) => (
                      <p key={index} className="mt-0.5 flex items-start gap-1.5 text-xs font-medium text-amber-700">
                        <AlertTriangle size={12} className="mt-0.5 shrink-0" aria-hidden="true" />
                        {conflict.message}
                      </p>
                    ))}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        {preview?.requiresApproval && <p className="px-5 pb-2 text-xs font-medium text-amber-700" role="alert">Lịch các bước cần đổi qua đề xuất kế hoạch</p>}
        {error && <p className="px-5 pb-2 text-xs font-medium text-red-600" role="alert">{error}</p>}
        <div className="flex items-center justify-end gap-2 border-t border-zinc-100 px-5 py-3">
          {conflictCount > 0 && <span className="mr-auto text-xs font-medium text-amber-700">{conflictCount} bước xung đột</span>}
          <button ref={cancelRef} type="button" onClick={onCancel} disabled={pending} className="tf-button-secondary !min-h-8 !px-3 !py-1 text-xs">Huỷ</button>
          <button ref={confirmRef} type="button" onClick={confirm} disabled={!preview || preview.requiresApproval || pending} className="tf-button-primary !min-h-8 !px-3 !py-1 text-xs" aria-busy={pending}>
            Xác nhận dời
          </button>
        </div>
      </div>
    </div>
  );
}
