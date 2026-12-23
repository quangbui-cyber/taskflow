"use client";

import { useState } from "react";
import Board from "@/components/Board";
import TaskWorkspaceModal from "@/components/TaskWorkspaceModal";
import ProjectTimeline from "@/components/workload/ProjectTimeline";
import TaskPlanPanel from "@/components/workload/TaskPlanPanel";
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
  window.history.replaceState(window.history.state, "", url);
}

export default function ProjectTaskViews({
  projectId,
  tasks,
  members,
  currentUserId,
  initialTaskId,
  view,
  timeline,
  window: range,
}: {
  projectId: string;
  tasks: TaskDTO[];
  members: MemberDTO[];
  currentUserId: string;
  initialTaskId: string | null;
  /** Kanban và Gantt là hai tab riêng của trang dự án; đổi tab là đổi URL nên component được dựng lại. */
  view: ProjectTaskView;
  timeline: ProjectTimelineDTO;
  window: { from: ISODate; to: ISODate };
  usesMock?: boolean;
}) {
  const [plans, setPlans] = useState(() => new Map(timeline.plans.map((plan) => [plan.taskId, plan])));
  const [conflicts, setConflicts] = useState<TimelineConflictDTO[]>(timeline.conflicts);
  const [ganttTaskId, setGanttTaskId] = useState<string | null>(view === "gantt" ? initialTaskId : null);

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

  const planSectionFor = (task: TaskDTO) => {
    const plan = plans.get(task.id);
    if (!plan) return null;
    return (
      <TaskPlanPanel
        key={`${task.id}-${plan.planningVersion}-${plan.parentDatesMode ?? ""}-${plan.rollupStartOn ?? ""}-${plan.rollupEndOn ?? ""}`}
        projectId={projectId}
        plan={plan}
        groups={timeline.groups}
        conflicts={conflicts}
        onSaved={onPlanSaved}
      />
    );
  };

  const stepsSectionFor = (task: TaskDTO, openTask: (taskId: string) => void) => (
    <TaskStepsPanel key={task.id} projectId={projectId} task={task} tasks={tasks} members={members} calendar={timeline.calendar} stepSummaries={timeline.taskSteps} onOpenTask={openTask} />
  );

  const openInGantt = (taskId: string | null) => {
    setGanttTaskId(taskId);
    replaceParams({ task: taskId });
  };

  const ganttTask = ganttTaskId ? tasks.find((task) => task.id === ganttTaskId) ?? null : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {view === "kanban" ? (
        <Board
          projectId={projectId}
          tasks={tasks}
          members={members}
          currentUserId={currentUserId}
          initialTaskId={initialTaskId}
          plans={plans}
          groups={timeline.groups}
          taskSteps={timeline.taskSteps}
          planSectionFor={planSectionFor}
          stepsSectionFor={stepsSectionFor}
          onOpenTaskChange={(taskId) => replaceParams({ task: taskId })}
        />
      ) : (
        <ProjectTimeline
          projectId={projectId}
          tasks={tasks}
          members={members}
          currentUserId={currentUserId}
          timeline={timeline}
          window={range}
          plans={plans}
          conflicts={conflicts}
          onPlansChange={onPlanSaved}
          onOpenTask={openInGantt}
        />
      )}

      {view === "gantt" && ganttTask && (
        <TaskWorkspaceModal
          key={ganttTask.id}
          task={ganttTask}
          members={members}
          currentUserId={currentUserId}
          onClose={() => openInGantt(null)}
          planSection={planSectionFor(ganttTask)}
          stepsSection={stepsSectionFor(ganttTask, openInGantt)}
        />
      )}
    </div>
  );
}
