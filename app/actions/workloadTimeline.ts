"use server";

import { revalidatePath } from "next/cache";
import { workloadEnabled } from "@/lib/features";
import { stageAApi } from "@/lib/workload/stageAData";
import type {
  ActionResult,
  ApplyTaskTemplateInput,
  ApplyTemplateInput,
  CalendarInput,
  DependencyInput,
  GroupInput,
  MilestoneInput,
  PlanPatch,
  RoleInput,
  SaveTaskTemplateInput,
  SaveTemplateInput,
} from "@/lib/workload/stageAContract";

const disabled = { ok: false, code: "UNAVAILABLE", message: "Điều phối đang tắt" } as const;

async function run<T>(projectPath: string | null, call: () => Promise<ActionResult<T>>): Promise<ActionResult<T>> {
  if (!workloadEnabled()) return disabled;
  const result = await call();
  if (result.ok) {
    if (projectPath) revalidatePath(projectPath);
    revalidatePath("/workload");
    revalidatePath("/workload/schedule");
  }
  return result;
}

export async function previewTaskPlanAction(patch: PlanPatch) {
  if (!workloadEnabled()) return disabled;
  return stageAApi().previewTaskPlan(patch);
}

export async function saveTaskPlanAction(projectId: string, patch: PlanPatch) {
  return run(`/projects/${projectId}`, () => stageAApi().saveTaskPlan(patch));
}

export async function saveDependencyAction(projectId: string, input: DependencyInput) {
  return run(`/projects/${projectId}`, () => stageAApi().saveDependency(input));
}

export async function deleteDependencyAction(projectId: string, id: string, expectedVersion: number) {
  return run(`/projects/${projectId}`, () => stageAApi().deleteDependency({ id, expectedVersion }));
}

export async function saveGroupAction(input: GroupInput) {
  return run(`/projects/${input.projectId}`, () => stageAApi().saveGroup(input));
}

export async function deleteGroupAction(projectId: string, id: string, expectedVersion: number) {
  return run(`/projects/${projectId}`, () => stageAApi().deleteGroup({ id, expectedVersion }));
}

export async function saveMilestoneAction(input: MilestoneInput) {
  return run(`/projects/${input.projectId}`, () => stageAApi().saveMilestone(input));
}

export async function deleteMilestoneAction(projectId: string, id: string, expectedVersion: number) {
  return run(`/projects/${projectId}`, () => stageAApi().deleteMilestone({ id, expectedVersion }));
}

export async function saveCalendarAction(input: CalendarInput) {
  return run(`/projects/${input.projectId}`, () => stageAApi().saveCalendar(input));
}

// ---------- W-55: template timeline ----------

export async function listTemplatesAction() {
  if (!workloadEnabled()) return disabled;
  return stageAApi().listTemplates();
}

export async function previewTemplateAction(projectId: string, templateId: string, eventDate: string) {
  if (!workloadEnabled()) return disabled;
  return stageAApi().previewTemplate({ projectId, templateId, eventDate });
}

export async function applyTemplateAction(input: ApplyTemplateInput) {
  return run(`/projects/${input.projectId}`, () => stageAApi().applyTemplate(input));
}

export async function saveTemplateAction(input: SaveTemplateInput) {
  return run(null, () => stageAApi().saveTemplate(input));
}

export async function deleteTemplateAction(id: string, expectedVersion: number) {
  return run(null, () => stageAApi().deleteTemplate({ id, expectedVersion }));
}

// ---------- W-63: template việc và các bước ----------

export async function listTaskTemplatesAction() {
  if (!workloadEnabled()) return disabled;
  return stageAApi().listTaskTemplates();
}

export async function getTaskTemplateAction(id: string) {
  if (!workloadEnabled()) return disabled;
  return stageAApi().getTaskTemplate({ id });
}

export async function saveTaskTemplateAction(input: SaveTaskTemplateInput) {
  return run(null, () => stageAApi().saveTaskTemplate(input));
}

export async function deleteTaskTemplateAction(id: string, expectedVersion: number) {
  return run(null, () => stageAApi().deleteTaskTemplate({ id, expectedVersion }));
}

export async function getTaskStepsAction(taskId: string) {
  if (!workloadEnabled()) return disabled;
  return stageAApi().getTaskSteps({ taskId });
}

export async function applyTaskTemplateAction(projectId: string, input: ApplyTaskTemplateInput) {
  return run(`/projects/${projectId}`, () => stageAApi().applyTaskTemplate(input));
}

export async function addSubtaskAction(projectId: string, parentTaskId: string, title: string) {
  return run(`/projects/${projectId}`, () => stageAApi().addSubtask({ parentTaskId, title }));
}

// ---------- W-64: hệ bước trên Gantt và vai trò dự án ----------

export async function resetParentDatesAction(projectId: string, taskId: string) {
  return run(`/projects/${projectId}`, () => stageAApi().resetParentDates({ taskId }));
}

export async function previewShiftStepsAction(parentTaskId: string, newDueDate: string) {
  if (!workloadEnabled()) return disabled;
  return stageAApi().previewShiftSteps({ parentTaskId, newDueDate });
}

export async function shiftStepsAction(projectId: string, parentTaskId: string, newDueDate: string) {
  return run(`/projects/${projectId}`, () => stageAApi().shiftSteps({ parentTaskId, newDueDate }));
}

export async function setStepParentAction(projectId: string, taskId: string, parentTaskId: string | null) {
  return run(`/projects/${projectId}`, () => stageAApi().setStepParent({ taskId, parentTaskId }));
}

export async function listRolesAction() {
  if (!workloadEnabled()) return disabled;
  return stageAApi().listRoles();
}

export async function saveRoleAction(input: RoleInput) {
  return run(null, () => stageAApi().saveRole(input));
}

export async function getProjectRolesAction(projectId: string) {
  if (!workloadEnabled()) return disabled;
  return stageAApi().getProjectRoles({ projectId });
}

export async function saveProjectRoleAction(projectId: string, roleId: string, userId: string | null) {
  return run(`/projects/${projectId}`, () => stageAApi().saveProjectRole({ projectId, roleId, userId }));
}
