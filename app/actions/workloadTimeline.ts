"use server";

import { revalidatePath } from "next/cache";
import { workloadEnabled } from "@/lib/features";
import { stageAApi } from "@/lib/workload/stageAData";
import type {
  ActionResult, ApplyTemplateInput, CalendarInput, DependencyInput, GroupInput, MilestoneConstraintInput,
  MilestoneInput, PlanPatch, SaveTemplateInput,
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
