"use client";

import { useState, useTransition } from "react";
import { AlertTriangle, CalendarRange } from "lucide-react";
import { resetParentDatesAction, saveTaskPlanAction } from "@/app/actions/workloadTimeline";
import { useInteraction } from "@/components/InteractionProvider";
import TaskPlanFields from "./TaskPlanFields";
import type { TaskPlanDTO, TimelineConflictDTO, TimelineGroupDTO } from "@/lib/workload/stageAContract";
import { formatDayMonth, isoToDateVN } from "@/lib/workload/timelineDates";

export default function TaskPlanPanel(props: Parameters<typeof StageATaskPlanPanel>[0] & { planningEnabled?: boolean }) {
  if (!props.planningEnabled) return <StageATaskPlanPanel {...props} />;
  return <div className="space-y-2">
    <TaskPlanFields taskId={props.plan.taskId} />
    {props.plan.parentDatesMode && <ParentDatesModeControl {...props} />}
  </div>;
}

function ParentDatesModeControl({ projectId, plan, conflicts, onSaved }: Parameters<typeof StageATaskPlanPanel>[0]) {
  const [pending, startTransition] = useTransition();
  const { notify } = useInteraction();
  return (
    <div className="flex items-center gap-2 text-xs">
      <span className="text-zinc-500">{plan.parentDatesMode === "AUTO" ? "Theo các bước" : "Sửa tay"}</span>
      {plan.parentDatesMode === "MANUAL" && <button type="button" disabled={pending}
        className="text-xs font-medium text-brand-700 hover:text-brand-800"
        onClick={() => startTransition(async () => {
          const result = await resetParentDatesAction(projectId, plan.taskId);
          if (result.ok) onSaved(result.data, conflicts);
          else notify({ message: result.message, tone: "error" });
        })}>
        Lấy lại theo bước
      </button>}
    </div>
  );
}
function StageATaskPlanPanel({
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
  const followsSteps = plan.parentDatesMode === "AUTO" && Boolean(plan.rollupStartOn && plan.rollupEndOn);
  const shownStart = (followsSteps ? plan.rollupStartOn : plan.plannedStartOn) ?? "";
  const shownEnd = (followsSteps ? plan.rollupEndOn : plan.plannedEndOn) ?? "";
  const [parentRange, setParentRange] = useState(false);
  const [start, setStart] = useState(shownStart);
  const [end, setEnd] = useState(shownEnd);
  const [groupId, setGroupId] = useState(plan.groupId ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const due = plan.dueDate ? isoToDateVN(plan.dueDate) : null;
  const dirty = start !== shownStart || end !== shownEnd || groupId !== (plan.groupId ?? "");
  const overDue = Boolean(due && end && end > due);
  const taskConflicts = conflicts.filter((conflict) => conflict.taskId === plan.taskId && conflict.kind !== "DEADLINE");

  function save(nextStart: string, nextEnd: string, extendParent?: boolean) {
    setError(null);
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
        expectedTaskUpdatedAt: plan.taskUpdatedAt,
        plannedStartOn: nextStart || null,
        plannedEndOn: nextEnd || null,
        groupId: groupId || null,
        ...(extendParent === undefined ? {} : { extendParent }),
      });
      if (!result.ok) {
        if (result.code === "PARENT_RANGE") { setParentRange(true); return; }
        setError(result.message);
        return;
      }
      setParentRange(false);
      onSaved(result.data.plan, result.data.conflicts);
      notify(nextStart ? "Đã lưu lịch kế hoạch" : "Đã chuyển về Chưa lên kế hoạch");
    });
  }

  return (
    <section className="space-y-2.5" aria-labelledby={`plan-${plan.taskId}`}>
      <div className="flex items-center gap-1.5">
        <CalendarRange size={14} className="text-zinc-400" aria-hidden="true" />
        <h3 id={`plan-${plan.taskId}`} className="text-xs font-medium text-zinc-500">Kế hoạch</h3>
        {plan.parentDatesMode && <ParentDatesModeControl projectId={projectId} plan={plan} groups={groups} conflicts={conflicts} onSaved={onSaved} />}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <label className="block">
          <span className="sr-only">Bắt đầu kế hoạch</span>
          <input
            type="date"
            value={start}
            disabled={!plan.canEditPlan || pending}
            onChange={(event) => {
              setStart(event.target.value);
              if (!end || event.target.value > end) setEnd(event.target.value);
            }}
            className="tf-field !min-h-9 !px-2 text-sm"
            aria-label="Bắt đầu kế hoạch"
          />
        </label>
        <label className="block">
          <span className="sr-only">Kết thúc kế hoạch</span>
          <input
            type="date"
            value={end}
            min={start || undefined}
            disabled={!plan.canEditPlan || pending}
            onChange={(event) => setEnd(event.target.value)}
            className={`tf-field !min-h-9 !px-2 text-sm ${overDue ? "!border-red-300" : ""}`}
            aria-label="Kết thúc kế hoạch"
          />
        </label>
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
      {parentRange && (
        <div role="alertdialog" aria-label="Nới khoảng ngày việc cha?" className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium text-zinc-800">Nới khoảng ngày việc cha?</span>
          <button type="button" disabled={pending} className="tf-button-secondary" onClick={() => save(start, end, false)}>Không</button>
          <button type="button" disabled={pending} className="tf-button-primary" onClick={() => save(start, end, true)}>Nới</button>
        </div>
      )}
      {error && <p className="text-xs font-medium text-red-600" role="alert">{error}</p>}
      {plan.canEditPlan && (dirty || (!followsSteps && plan.plannedStartOn)) && (
        <div className="flex flex-wrap gap-2">
          {dirty && (
            <button type="button" disabled={pending} onClick={() => save(start, end)} className="tf-button-primary !min-h-8 !px-3 !py-1 text-xs">
              Lưu lịch
            </button>
          )}
          {!dirty && !followsSteps && plan.plannedStartOn && (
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
