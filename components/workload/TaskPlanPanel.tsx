"use client";

import { useState, useTransition } from "react";
import { AlertTriangle, CalendarRange } from "lucide-react";
import { saveTaskPlanAction } from "@/app/actions/workloadTimeline";
import { useInteraction } from "@/components/InteractionProvider";
import TaskPlanFields from "./TaskPlanFields";
import type { TaskPlanDTO, TimelineConflictDTO, TimelineGroupDTO } from "@/lib/workload/stageAContract";
import { formatDayMonth, isoToDateVN } from "@/lib/workload/timelineDates";

export default function TaskPlanPanel(props: Parameters<typeof StageATaskPlanPanel>[0] & { planningEnabled?: boolean }) {
  return props.planningEnabled ? <TaskPlanFields taskId={props.plan.taskId} /> : <StageATaskPlanPanel {...props} />;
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
  const [start, setStart] = useState(plan.plannedStartOn ?? "");
  const [end, setEnd] = useState(plan.plannedEndOn ?? "");
  const [groupId, setGroupId] = useState(plan.groupId ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const due = plan.dueDate ? isoToDateVN(plan.dueDate) : null;
  const dirty = start !== (plan.plannedStartOn ?? "") || end !== (plan.plannedEndOn ?? "") || groupId !== (plan.groupId ?? "");
  const overDue = Boolean(due && end && end > due);
  const taskConflicts = conflicts.filter((conflict) => conflict.taskId === plan.taskId && conflict.kind !== "DEADLINE");

  function save(nextStart: string, nextEnd: string) {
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
      });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      onSaved(result.data.plan, result.data.conflicts);
      notify(nextStart ? "Đã lưu lịch kế hoạch" : "Đã chuyển về Chưa lên kế hoạch");
    });
  }

  return (
    <section className="space-y-2.5" aria-labelledby={`plan-${plan.taskId}`}>
      <div className="flex items-center gap-1.5">
        <CalendarRange size={14} className="text-zinc-400" aria-hidden="true" />
        <h3 id={`plan-${plan.taskId}`} className="text-xs font-medium text-zinc-500">Kế hoạch</h3>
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
      {error && <p className="text-xs font-medium text-red-600" role="alert">{error}</p>}
      {plan.canEditPlan && (dirty || plan.plannedStartOn) && (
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
