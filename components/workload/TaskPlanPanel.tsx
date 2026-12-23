"use client";

import { useState, useTransition } from "react";
import { AlertTriangle, CalendarRange } from "lucide-react";
import { resetParentDatesAction, saveTaskPlanAction } from "@/app/actions/workloadTimeline";
import { useInteraction } from "@/components/InteractionProvider";
import { DateField } from "@/components/TemporalFields";
import type { TaskPlanDTO, TimelineConflictDTO, TimelineGroupDTO } from "@/lib/workload/stageAContract";
import { formatDayMonth, isoToDateVN } from "@/lib/workload/timelineDates";

export default function TaskPlanPanel({
  projectId,
  plan,
  groups,
  conflicts,
  onSaved,
}: {
  projectId: string;
  plan: TaskPlanDTO;
  groups: TimelineGroupDTO[];
  conflicts: TimelineConflictDTO[];
  onSaved: (plan: TaskPlanDTO, conflicts: TimelineConflictDTO[]) => void;
}) {
  const { notify } = useInteraction();
  // W-64: việc có bước ở chế độ AUTO hiện khoảng ngày trải theo bước; chưa bước nào có lịch thì giữ ngày riêng.
  const followsSteps = plan.parentDatesMode === "AUTO" && Boolean(plan.rollupStartOn && plan.rollupEndOn);
  const shownStart = (followsSteps ? plan.rollupStartOn : plan.plannedStartOn) ?? "";
  const shownEnd = (followsSteps ? plan.rollupEndOn : plan.plannedEndOn) ?? "";
  const [start, setStart] = useState(shownStart);
  const [end, setEnd] = useState(shownEnd);
  /** Lịch bước ra ngoài khoảng ngày việc cha đang sửa tay: chờ người chọn nới hay không. */
  const [askExtend, setAskExtend] = useState<{ start: string; end: string } | null>(null);
  const [groupId, setGroupId] = useState(plan.groupId ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const due = plan.dueDate ? isoToDateVN(plan.dueDate) : null;
  const dirty = start !== shownStart || end !== shownEnd || groupId !== (plan.groupId ?? "");
  const overDue = Boolean(due && end && end > due);
  const taskConflicts = conflicts.filter((conflict) => conflict.taskId === plan.taskId && conflict.kind !== "DEADLINE");

  function save(nextStart: string, nextEnd: string, extendParent?: boolean) {
    setError(null);
    setAskExtend(null);
    if ((nextStart === "") !== (nextEnd === "")) {
      setError("Cần cả ngày bắt đầu và ngày kết thúc");
      return;
    }
    if (nextStart && nextEnd && nextStart > nextEnd) {
      setError("Ngày kết thúc phải từ ngày bắt đầu trở đi");
      return;
    }
    startTransition(async () => {
      const result = await saveTaskPlanAction(projectId, {
        taskId: plan.taskId,
        expectedPlanningVersion: plan.planningVersion,
        plannedStartOn: nextStart || null,
        plannedEndOn: nextEnd || null,
        groupId: groupId || null,
        extendParent,
      });
      if (!result.ok) {
        if (result.code === "PARENT_RANGE") setAskExtend({ start: nextStart, end: nextEnd });
        else setError(result.message);
        return;
      }
      onSaved(result.data.plan, result.data.conflicts);
      notify(nextStart ? "Đã lưu lịch kế hoạch" : "Đã chuyển về Chưa lên kế hoạch");
    });
  }

  function resetToSteps() {
    setError(null);
    startTransition(async () => {
      const result = await resetParentDatesAction(projectId, plan.taskId);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      onSaved(result.data, conflicts);
      notify("Ngày việc theo lại các bước");
    });
  }

  return (
    <section className="space-y-2.5" aria-labelledby={`plan-${plan.taskId}`}>
      <div className="flex items-center gap-1.5">
        <CalendarRange size={14} className="text-zinc-400" aria-hidden="true" />
        <h3 id={`plan-${plan.taskId}`} className="text-xs font-medium text-zinc-500">Kế hoạch</h3>
        {plan.parentDatesMode && (
          <span className="ml-auto text-[11px] font-medium text-zinc-400">
            {plan.parentDatesMode === "AUTO" ? "Theo các bước" : "Sửa tay"}
          </span>
        )}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <DateField
          hideLabel
          compact
          ariaLabel="Bắt đầu kế hoạch"
          placeholder="Bắt đầu"
          value={start}
          disabled={!plan.canEditPlan || pending}
          onChange={(nextStart) => {
            setStart(nextStart);
            if (!end || (nextStart && nextStart > end)) setEnd(nextStart);
          }}
        />
        <DateField
          hideLabel
          compact
          ariaLabel="Kết thúc kế hoạch"
          placeholder="Kết thúc"
          value={end}
          minDate={start || undefined}
          disabled={!plan.canEditPlan || pending}
          invalid={overDue}
          onChange={setEnd}
        />
      </div>
      {groups.length > 0 && (
        <select
          value={groupId}
          disabled={!plan.canEditPlan || pending}
          onChange={(event) => setGroupId(event.target.value)}
          className="tf-field !min-h-9 !px-2 text-sm"
          aria-label="Giai đoạn hoặc mảng"
        >
          <option value="">Chưa xếp nhóm</option>
          {groups.map((group) => (
            <option key={group.id} value={group.id}>
              {group.parentId ? "— " : ""}
              {group.name}
            </option>
          ))}
        </select>
      )}
      {overDue && due && (
        <p className="flex items-start gap-1.5 text-xs font-medium text-red-600">
          <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
          Kế hoạch kết thúc sau hạn cam kết {formatDayMonth(due)}
        </p>
      )}
      {taskConflicts.map((conflict, index) => (
        <p key={index} className="flex items-start gap-1.5 text-xs font-medium text-amber-700">
          <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
          {conflict.message}
        </p>
      ))}
      {askExtend && (
        <div className="tf-popover-enter flex flex-wrap items-center gap-2 rounded-[10px] bg-white px-2.5 py-2 ring-1 ring-zinc-200" role="group" aria-label="Nới khoảng ngày việc cha">
          <span className="min-w-0 flex-1 text-xs font-medium text-zinc-800">Nới khoảng ngày việc cha?</span>
          <button type="button" disabled={pending} onClick={() => save(askExtend.start, askExtend.end, false)} className="px-1.5 text-xs font-medium text-zinc-500 hover:text-zinc-900">
            Không
          </button>
          <button type="button" disabled={pending} onClick={() => save(askExtend.start, askExtend.end, true)} className="tf-button-primary !min-h-7 !px-2.5 !py-0.5 text-xs">
            Nới
          </button>
        </div>
      )}
      {error && <p className="text-xs font-medium text-red-600" role="alert">{error}</p>}
      {plan.canEditPlan && plan.parentDatesMode === "MANUAL" && !dirty && (
        <button type="button" disabled={pending} onClick={resetToSteps} className="text-xs font-medium text-brand-700 hover:text-brand-800">
          Lấy lại theo bước
        </button>
      )}
      {plan.canEditPlan && (dirty || (!followsSteps && plan.plannedStartOn)) && (
        <div className="flex flex-wrap gap-2">
          {dirty && (
            <button type="button" disabled={pending} onClick={() => save(start, end)} className="tf-button-primary !min-h-8 !px-3 !py-1 text-xs">
              Lưu lịch
            </button>
          )}
          {!dirty && plan.plannedStartOn && (
            <button
              type="button"
              disabled={pending}
              onClick={() => {
                setStart("");
                setEnd("");
                save("", "");
              }}
              className="text-xs font-medium text-zinc-500 hover:text-zinc-900"
            >
              Bỏ lịch
            </button>
          )}
        </div>
      )}
    </section>
  );
}
