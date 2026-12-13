import "server-only";
import { requireUser } from "../auth";
import { prisma } from "../prisma";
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

export async function stageAApi(): Promise<WorkloadStageAApi> {
  const { id } = await requireUser();
  const actor = { id };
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
  } satisfies WorkloadStageAApi;
}
