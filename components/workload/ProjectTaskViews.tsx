"use client";

import { useState } from "react";
import { GanttChart, KanbanSquare } from "lucide-react";
import Board from "@/components/Board";
import TaskWorkspaceModal from "@/components/TaskWorkspaceModal";
import ProjectTimeline from "@/components/workload/ProjectTimeline";
import TaskPlanPanel from "@/components/workload/TaskPlanPanel";
import EventCountdown from "@/components/workload/EventCountdown";
import { pickEventDate } from "@/lib/workload/timelineDates";
import TaskStepsPanel from "@/components/workload/TaskStepsPanel";
import type { MemberDTO, TaskDTO } from "@/lib/types";
import type { ISODate, ProjectTimelineDTO, TaskPlanDTO, TimelineConflictDTO } from "@/lib/workload/stageAContract";

export type ProjectTaskView = "kanban" | "gantt";

function replaceParams(update: Record<string, string | null>) {
  const url = new URL(window.location.href);
  for (const [key, value] of Object.entries(update)) {
    if (value === null) url.searchParams.delete(key);
    else url.searchParams.set(key, value);
  }
  window.history.replaceState(null, "", url);
}

export default function ProjectTaskViews({
  projectId,
  tasks,
  members,
  currentUserId,
  reviewEnabled = false,
  initialTaskId,
  initialView,
  timeline,
  window: range,
}: {
  projectId: string;
  tasks: TaskDTO[];
  members: MemberDTO[];
  currentUserId: string;
  reviewEnabled?: boolean;
  initialTaskId: string | null;
  initialView: ProjectTaskView;
  timeline: ProjectTimelineDTO;
  window: { from: ISODate; to: ISODate };
}) {
  const [view, setView] = useState<ProjectTaskView>(initialView);
  const [plans, setPlans] = useState(() => new Map(timeline.plans.map((plan) => [plan.taskId, plan])));
  const [conflicts, setConflicts] = useState<TimelineConflictDTO[]>(timeline.conflicts);
  const [openTaskId, setOpenTaskId] = useState(initialTaskId);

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
    replaceParams({ view: next === "kanban" ? null : next });
  }

  function openTask(taskId: string | null) {
    setOpenTaskId(taskId);
    replaceParams({ task: taskId });
  }

  const planSectionFor = (task: TaskDTO) => {
    const plan = plans.get(task.id);
    if (!plan) return null;
    return (
      <TaskPlanPanel
        key={`${task.id}-${plan.planningVersion}-${plan.parentDatesMode}-${plan.rollupStartOn}-${plan.rollupEndOn}`}
        projectId={projectId}
        planningEnabled={reviewEnabled}
        plan={plan}
        groups={timeline.groups}
        conflicts={conflicts}
        onSaved={onPlanSaved}
      />
    );
  };

  const stepsSectionFor = (task: TaskDTO, open: (taskId: string) => void) => (
    <TaskStepsPanel key={task.id} projectId={projectId} task={task} tasks={tasks} members={members} calendar={timeline.calendar}
      currentUserId={currentUserId} reviewEnabled={reviewEnabled} stepSummaries={timeline.taskSteps} onOpenTask={open} />
  );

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

  const ganttTask = view === "gantt" && openTaskId ? tasks.find((task) => task.id === openTaskId) ?? null : null;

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
          reviewEnabled={reviewEnabled}
          initialTaskId={openTaskId}
          plans={plans}
          taskSteps={timeline.taskSteps}
          planSectionFor={planSectionFor}
          onOpenTaskChange={openTask}
          stepsSectionFor={stepsSectionFor}
        />
      ) : (
        <ProjectTimeline
          reviewEnabled={reviewEnabled}
          currentUserId={currentUserId}
          projectId={projectId}
          tasks={tasks}
          members={members}
          timeline={timeline}
          showExecutionParty={reviewEnabled || tasks.some((task) => (task.executionParty ?? "COMPANY") !== "COMPANY")}
          window={range}
          plans={plans}

          conflicts={conflicts}
          onPlansChange={onPlanSaved}
          toolbarStart={viewToggle}
          onOpenTask={openTask}
        />
      )}

      {ganttTask && (
        <TaskWorkspaceModal
          key={ganttTask.id}
          task={ganttTask}
          members={members}
          currentUserId={currentUserId}
          reviewEnabled={reviewEnabled}
          onClose={() => openTask(null)}
          planSection={planSectionFor(ganttTask)}
          stepsSection={stepsSectionFor(ganttTask, openTask)}
        />
      )}
    </div>
  );
}
