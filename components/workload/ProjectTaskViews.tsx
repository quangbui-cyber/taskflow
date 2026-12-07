"use client";

import { useState } from "react";
import { GanttChart, KanbanSquare } from "lucide-react";
import Board from "@/components/Board";
import TaskWorkspaceModal from "@/components/TaskWorkspaceModal";
import ProjectTimeline from "@/components/workload/ProjectTimeline";
import TaskPlanPanel from "@/components/workload/TaskPlanPanel";
import EventCountdown from "@/components/workload/EventCountdown";
import { pickEventDate } from "@/lib/workload/timelineDates";
import type { MemberDTO, TaskDTO } from "@/lib/types";
import type { ISODate, ProjectTimelineDTO, TaskPlanDTO, TimelineConflictDTO } from "@/lib/workload/stageAContract";

export type ProjectTaskView = "kanban" | "gantt";

function replaceParams(update: Record<string, string | null>) {
  const url = new URL(window.location.href);
  for (const [key, value] of Object.entries(update)) {
    if (value === null) url.searchParams.delete(key);
    else url.searchParams.set(key, value);
  }
  window.history.replaceState(window.history.state, "", url);
}

export default function ProjectTaskViews({
  projectId,
  tasks,
  members,
  currentUserId,
  initialTaskId,
  initialView,
  timeline,
  window: range,
}: {
  projectId: string;
  tasks: TaskDTO[];
  members: MemberDTO[];
  currentUserId: string;
  initialTaskId: string | null;
  initialView: ProjectTaskView;
  timeline: ProjectTimelineDTO;
  window: { from: ISODate; to: ISODate };
  usesMock?: boolean;
}) {
  const [view, setView] = useState<ProjectTaskView>(initialView);
  const [plans, setPlans] = useState(() => new Map(timeline.plans.map((plan) => [plan.taskId, plan])));
  const [conflicts, setConflicts] = useState<TimelineConflictDTO[]>(timeline.conflicts);
  const [ganttTaskId, setGanttTaskId] = useState<string | null>(initialView === "gantt" ? initialTaskId : null);

  // Server trả timeline mới sau revalidate: đồng bộ lại state cục bộ ngay trong render.
  const [syncedTimeline, setSyncedTimeline] = useState(timeline);
  if (syncedTimeline !== timeline) {
    setSyncedTimeline(timeline);
    setPlans(new Map(timeline.plans.map((plan) => [plan.taskId, plan])));
    setConflicts(timeline.conflicts);
  }

  function onPlanSaved(plan: TaskPlanDTO, nextConflicts: TimelineConflictDTO[]) {
    setPlans((current) => new Map(current).set(plan.taskId, plan));
    setConflicts(nextConflicts);
  }

  function switchView(next: ProjectTaskView) {
    setView(next);
    setGanttTaskId(null);
    replaceParams({ view: next === "kanban" ? null : next, task: null });
  }

  const planSectionFor = (task: TaskDTO) => {
    const plan = plans.get(task.id);
    if (!plan) return null;
    return (
      <TaskPlanPanel
        key={`${task.id}-${plan.planningVersion}`}
        projectId={projectId}
        plan={plan}
        groups={timeline.groups}
        conflicts={conflicts}
        onSaved={onPlanSaved}
      />
    );
  };

  const eventDate = pickEventDate(
    timeline.asOf,
    timeline.milestones.filter((milestone) => milestone.isEventDay).map((milestone) => milestone.onDate),
  );

  const viewToggle = (
    <div className="flex rounded-[8px] bg-zinc-100 p-0.5" role="group" aria-label="Kiểu xem công việc">
          {([
            { key: "kanban", label: "Kanban", icon: KanbanSquare },
            { key: "gantt", label: "Gantt", icon: GanttChart },
          ] as const).map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              type="button"
              aria-pressed={view === key}
              onClick={() => switchView(key)}
              className={`inline-flex items-center gap-1.5 rounded-[7px] px-3 py-1.5 text-sm font-medium transition-colors ${
                view === key ? "bg-white text-zinc-950 shadow-sm" : "text-zinc-500 hover:text-zinc-800"
              }`}
            >
              <Icon size={15} aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>
  );
  const eventInfo = (
    <>
      {eventDate && <span className="text-xs text-zinc-500"><EventCountdown asOf={timeline.asOf} date={eventDate} withDate /></span>}
    </>
  );

  const ganttTask = ganttTaskId ? tasks.find((task) => task.id === ganttTaskId) ?? null : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {view === "kanban" && (
        <div className="flex items-center gap-3 border-b border-zinc-200 bg-white px-4 py-2 sm:px-6">
          {viewToggle}
          <div className="ml-auto flex items-center gap-3">{eventInfo}</div>
        </div>
      )}

      {view === "kanban" ? (
        <Board
          projectId={projectId}
          tasks={tasks}
          members={members}
          currentUserId={currentUserId}
          initialTaskId={initialView === "kanban" ? initialTaskId : null}
          plans={plans}
          planSectionFor={planSectionFor}
          onOpenTaskChange={(taskId) => replaceParams({ task: taskId })}
        />
      ) : (
        <ProjectTimeline
          projectId={projectId}
          tasks={tasks}
          members={members}
          timeline={timeline}
          window={range}
          plans={plans}
          conflicts={conflicts}
          onPlansChange={onPlanSaved}
          toolbarStart={viewToggle}
          onOpenTask={(taskId) => {
            setGanttTaskId(taskId);
            replaceParams({ task: taskId });
          }}
        />
      )}

      {view === "gantt" && ganttTask && (
        <TaskWorkspaceModal
          task={ganttTask}
          members={members}
          currentUserId={currentUserId}
          onClose={() => {
            setGanttTaskId(null);
            replaceParams({ task: null });
          }}
          planSection={planSectionFor(ganttTask)}
        />
      )}
    </div>
  );
}
