"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { addDraftChange, addProposalToDraft, applySelectedDraft, cancelPlanningDraft, createDraft,
  createTaskPlanProposal, previewDraftSelection, saveDraft, withdrawTaskPlanProposal } from "@/lib/workload/drafts";
import { proposeChainChanges, proposeDependencyChange } from "@/lib/workload/scheduling";
import { readTaskPlanning } from "@/lib/workload/planningView";
import { previewChanges } from "@/lib/workload/preview";
import { applyAccountingSwitch, previewAccountingSwitch } from "@/lib/workload/accountingSwitch";

export async function readTaskPlanningAction(taskId: string) {
  return readTaskPlanning(prisma, await requireUser(), taskId);
}

export async function previewTaskProposalAction(input: Omit<Parameters<typeof previewChanges>[2], "asOf">) {
  return previewChanges(prisma, await requireUser(), { ...input, asOf: new Date() });
}

export async function previewTaskAccountingAction(input: Parameters<typeof previewAccountingSwitch>[2]) {
  return previewAccountingSwitch(prisma, await requireUser(), input);
}

export async function applyTaskAccountingAction(input: Parameters<typeof applyAccountingSwitch>[2]) {
  const result = await applyAccountingSwitch(prisma, await requireUser(), input);
  if (result.ok) revalidatePath("/workload", "layout");
  return result;
}

export async function submitTaskPlanAction(input: Parameters<typeof createTaskPlanProposal>[2]) {
  return createTaskPlanProposal(prisma, await requireUser(), input);
}

export async function proposeTaskDependencyAction(input: Parameters<typeof proposeDependencyChange>[2]) {
  return proposeDependencyChange(prisma, await requireUser(), input);
}

export async function previewTaskChainAction(input: Omit<Parameters<typeof proposeChainChanges>[2], "asOf">) {
  return proposeChainChanges(prisma, await requireUser(), { ...input, asOf: new Date() });
}

export async function createPlanningDraftAction(input: Parameters<typeof createDraft>[2]) {
  return createDraft(prisma, await requireUser(), input);
}

export async function addPlanningProposalAction(input: Parameters<typeof addProposalToDraft>[2]) {
  return addProposalToDraft(prisma, await requireUser(), input);
}

export async function addPlanningDraftChangeAction(input: Parameters<typeof addDraftChange>[2]) {
  return addDraftChange(prisma, await requireUser(), input);
}

export async function editPlanningDraftChangeAction(input: Parameters<typeof saveDraft>[2]) {
  return saveDraft(prisma, await requireUser(), input);
}

export async function cancelPlanningDraftAction(input: Parameters<typeof cancelPlanningDraft>[2]) {
  return cancelPlanningDraft(prisma, await requireUser(), input);
}

export async function withdrawPlanningProposalAction(input: Parameters<typeof withdrawTaskPlanProposal>[2]) {
  return withdrawTaskPlanProposal(prisma, await requireUser(), input);
}

export async function previewPlanningDraftAction(input: Parameters<typeof previewDraftSelection>[2]) {
  return previewDraftSelection(prisma, await requireUser(), input);
}

export async function applyPlanningDraftAction(input: Parameters<typeof applySelectedDraft>[2]) {
  const result = await applySelectedDraft(prisma, await requireUser(), input);
  if (result.ok) {
    revalidatePath("/workload", "layout");
    revalidatePath("/tasks");
    revalidatePath("/projects/[id]", "page");
  }
  return result;
}
