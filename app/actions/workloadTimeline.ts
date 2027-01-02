"use server";

import { revalidatePath } from "next/cache";
import { workloadEnabled } from "@/lib/features";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { reorderSteps } from "@/lib/workload/taskStepsService";
import { stageAApi } from "@/lib/workload/stageAData";
import type {
  ActionResult, ApplyTaskTemplateInput, ApplyTemplateInput, CalendarInput, DependencyInput, GroupInput,
  MilestoneConstraintInput, MilestoneInput, PlanPatch, RoleInput, SaveTaskTemplateInput, SaveTemplateInput,
} from "@/lib/workload/stageAContract";

const unavailable = { ok: false, code: "UNAVAILABLE", message: "Chưa thực hiện được thao tác Điều phối" } as const;

async function run<T>(
  projectId: string | undefined,
  call: (api: Awaited<ReturnType<typeof stageAApi>>) => Promise<ActionResult<T>>,
  write = true,
): Promise<ActionResult<T>> {
  if (!workloadEnabled()) return unavailable;
  const api = await stageAApi();
  let result: ActionResult<T>;
  try {
    result = await call(api);
  } catch {
    return unavailable;
  }
  if (result.ok && write) {
    if (typeof projectId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(projectId)) {
      revalidatePath("/projects/" + projectId);
    }
    revalidatePath("/tasks");
    revalidatePath("/workload");
    revalidatePath("/workload/schedule");
  }
  return result;
}

export async function previewTaskPlanAction(patch: PlanPatch) {
  return run(undefined, (api) => api.previewTaskPlan(patch), false);
}

export async function saveTaskPlanAction(projectId: string, patch: PlanPatch) {
  return run(projectId, (api) => api.saveTaskPlan(patch));
}

export async function saveDependencyAction(projectId: string, input: DependencyInput) {
  return run(projectId, (api) => api.saveDependency(input));
}

export async function deleteDependencyAction(projectId: string, id: string, expectedVersion: number) {
  return run(projectId, (api) => api.deleteDependency({ id, expectedVersion }));
}

export async function saveGroupAction(input: GroupInput) {
  return run(input.projectId, (api) => api.saveGroup(input));
}

export async function deleteGroupAction(projectId: string, id: string, expectedVersion: number) {
  return run(projectId, (api) => api.deleteGroup({ id, expectedVersion }));
}

export async function saveMilestoneAction(input: MilestoneInput) {
  return run(input.projectId, (api) => api.saveMilestone(input));
}

export async function deleteMilestoneAction(projectId: string, id: string, expectedVersion: number, reason?: string) {
  return run(projectId, (api) => api.deleteMilestone({ id, expectedVersion, reason }));
}

export async function saveMilestoneConstraintAction(projectId: string, input: MilestoneConstraintInput) {
  return run(projectId, (api) => api.saveMilestoneConstraint(input));
}

export async function deleteMilestoneConstraintAction(projectId: string, id: string, expectedVersion: number) {
  return run(projectId, (api) => api.deleteMilestoneConstraint({ id, expectedVersion }));
}

export async function saveCalendarAction(input: CalendarInput) {
  return run(input.projectId, (api) => api.saveCalendar(input));
}

export async function listTemplatesAction() {
  return run(undefined, (api) => api.listTemplates(), false);
}

export async function previewTemplateAction(projectId: string, templateId: string, eventDate: string) {
  return run(undefined, (api) => api.previewTemplate({ projectId, templateId, eventDate }), false);
}

export async function applyTemplateAction(input: ApplyTemplateInput) {
  return run(input.projectId, (api) => api.applyTemplate(input));
}

export async function saveTemplateAction(input: SaveTemplateInput) {
  return run(undefined, (api) => api.saveTemplate(input));
}

export async function deleteTemplateAction(id: string, expectedVersion: number) {
  return run(undefined, (api) => api.deleteTemplate({ id, expectedVersion }));
}

// ---------- W-63: template việc và các bước ----------

export async function listTaskTemplatesAction() {
  return run(undefined, (api) => api.listTaskTemplates(), false);
}

export async function getTaskTemplateAction(id: string) {
  return run(undefined, (api) => api.getTaskTemplate({ id }), false);
}

export async function saveTaskTemplateAction(input: SaveTaskTemplateInput) {
  return run(undefined, (api) => api.saveTaskTemplate(input));
}

export async function deleteTaskTemplateAction(id: string, expectedVersion: number) {
  return run(undefined, (api) => api.deleteTaskTemplate({ id, expectedVersion }));
}

export async function getTaskStepsAction(taskId: string) {
  return run(undefined, (api) => api.getTaskSteps({ taskId }), false);
}

export async function applyTaskTemplateAction(projectId: string, input: ApplyTaskTemplateInput) {
  return run(projectId, (api) => api.applyTaskTemplate(input));
}

export async function addSubtaskAction(projectId: string, parentTaskId: string, title: string) {
  return run(projectId, (api) => api.addSubtask({ parentTaskId, title }));
}

export async function resetParentDatesAction(projectId: string, taskId: string) {
  return run(projectId, (api) => api.resetParentDates({ taskId }));
}

export async function previewShiftStepsAction(parentTaskId: string, newDueDate: string) {
  return run(undefined, (api) => api.previewShiftSteps({ parentTaskId, newDueDate }), false);
}

export async function shiftStepsAction(projectId: string, parentTaskId: string, newDueDate: string) {
  return run(projectId, (api) => api.shiftSteps({ parentTaskId, newDueDate }));
}

export async function setStepParentAction(projectId: string, taskId: string, parentTaskId: string | null, groupId?: string | null) {
  return run(projectId, (api) => api.setStepParent({ taskId, parentTaskId, groupId }));
}

export async function reorderStepsAction(projectId: string, parentTaskId: string, orderedStepIds: string[]): Promise<ActionResult<null>> {
  if (!workloadEnabled()) return unavailable;
  const { id } = await requireUser();
  const result = await reorderSteps(prisma, { id }, projectId, parentTaskId, orderedStepIds).catch(() => unavailable);
  if (result.ok) revalidatePath("/projects/" + projectId);
  return result;
}

export async function listRolesAction() {
  return run(undefined, (api) => api.listRoles(), false);
}

export async function saveRoleAction(input: RoleInput) {
  return run(undefined, (api) => api.saveRole(input));
}

export async function getProjectRolesAction(projectId: string) {
  return run(projectId, (api) => api.getProjectRoles({ projectId }), false);
}

export async function saveProjectRoleAction(projectId: string, roleId: string, userId: string | null) {
  return run(projectId, (api) => api.saveProjectRole({ projectId, roleId, userId }));
}
