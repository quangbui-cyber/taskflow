import "server-only";
import { requireUser } from "../auth";
import { prisma } from "../prisma";
import { notify } from "../notify";
import { deleteMilestoneConstraintTx, saveMilestoneConstraintTx } from "./milestoneConstraints";
import { queryPortfolio, querySchedule } from "./queries";
import type { WorkloadStageAApi } from "./stageAContract";
import { todayVN } from "./timelineDates";
import {
  deleteDependencyStageA, deleteStructureStageA, getProjectTimeline, previewOrSaveTaskPlan, updateTaskPlanStageA,
  publishCalendarStageA, saveDependencyStageA, saveGroupStageA, saveMilestoneStageA,
} from "./timelineService";
import {
  applyTimelineTemplate, deleteTimelineTemplate, listTimelineTemplates, previewTimelineTemplate, saveTimelineTemplate,
} from "./timelineTemplates";


import { listTaskTemplates, getTaskTemplate, saveTaskTemplate, deleteTaskTemplate } from "./taskStepTemplates";
import { getTaskSteps, applyTaskTemplate, addSubtask, resetParentDates, setStepParent } from "./taskStepsService";
import { listRoles, saveRole, getProjectRoles, saveProjectRole } from "./workRoles";
import { previewShiftSteps, shiftSteps } from "./stepShift";
import { notifyStepAssignees } from "./stepNotifications";

export async function stageAApi() {
  const { id } = await requireUser();
  const actor = { id };
  const onAssigned = (stepIds: readonly string[], actorId: string) => notifyStepAssignees(prisma, stepIds, actorId, notify);
  if ((process.env.WORKLOAD_DATA_SOURCE?.trim().toLowerCase() || "db") !== "db") {
    throw new Error("Workload Stage A requires WORKLOAD_DATA_SOURCE=db");
  }
  return {
    getProjectTimeline: (input) => getProjectTimeline(prisma, actor, input),
    previewTaskPlan: (patch) => previewOrSaveTaskPlan(prisma, actor, patch, false),
    saveTaskPlan: (patch) => updateTaskPlanStageA(prisma, actor, patch),
    saveDependency: (input) => saveDependencyStageA(prisma, actor, input),
    deleteDependency: ({ id, expectedVersion }) => deleteDependencyStageA(prisma, actor, id, expectedVersion),
    saveGroup: (input) => saveGroupStageA(prisma, actor, input),
    deleteGroup: (input) => deleteStructureStageA(prisma, actor, "GROUP", input),
    saveMilestone: (input) => saveMilestoneStageA(prisma, actor, input),
    deleteMilestone: (input) => deleteStructureStageA(prisma, actor, "MILESTONE", input),
    saveMilestoneConstraint: (input) => prisma.$transaction((tx) => saveMilestoneConstraintTx(tx, actor, input)),
    deleteMilestoneConstraint: (input) => prisma.$transaction((tx) => deleteMilestoneConstraintTx(tx, actor, input)),
    saveCalendar: (input) => publishCalendarStageA(prisma, actor, input),
    listTemplates: () => listTimelineTemplates(prisma, actor),
    previewTemplate: (input) => previewTimelineTemplate(prisma, actor, input),
    applyTemplate: (input) => applyTimelineTemplate(prisma, actor, input),
    saveTemplate: (input) => saveTimelineTemplate(prisma, actor, input),
    deleteTemplate: (input) => deleteTimelineTemplate(prisma, actor, input),
    getPortfolioOverview: (filters) => queryPortfolio(prisma, actor, { ...filters, asOf: filters.asOf ?? todayVN() }),
    getCompanySchedule: (filters) => querySchedule(prisma, actor, { ...filters, asOf: filters.asOf ?? todayVN() }),
    listTaskTemplates: () => listTaskTemplates(prisma, actor),
    getTaskTemplate: ({ id }) => getTaskTemplate(prisma, actor, id),
    saveTaskTemplate: (input) => saveTaskTemplate(prisma, actor, input),
    deleteTaskTemplate: (input) => deleteTaskTemplate(prisma, actor, input),
    getTaskSteps: ({ taskId }) => getTaskSteps(prisma, actor, taskId),
    applyTaskTemplate: (input) => applyTaskTemplate(prisma, actor, input, onAssigned),
    addSubtask: (input) => addSubtask(prisma, actor, input, onAssigned),
    resetParentDates: ({ taskId }) => resetParentDates(prisma, actor, taskId),
    previewShiftSteps: (input) => previewShiftSteps(prisma, actor, input),
    shiftSteps: (input) => shiftSteps(prisma, actor, input),
    setStepParent: (input) => setStepParent(prisma, actor, input),
    listRoles: () => listRoles(prisma, actor),
    saveRole: (input) => saveRole(prisma, actor, input),
    getProjectRoles: ({ projectId }) => getProjectRoles(prisma, actor, projectId),
    saveProjectRole: (input) => saveProjectRole(prisma, actor, input),
  } satisfies WorkloadStageAApi;
}
