"use server";

import { confirmDemandMatch, queryDemandPlan, saveDemandOverride, saveDemandPlan } from "@/lib/workload/demandPlans";
import { addScenarioCapacityLine, queryResourceScenarios, readScenarioActualBaseline, realizeScenario, requestScenarioRealization, saveResourceScenario, setScenarioCapacityMonth } from "@/lib/workload/resourceScenarios";
import { revalidatePath } from "next/cache";
import { requireFeatureUser } from "@/lib/featureAccess";
import { prisma } from "@/lib/prisma";
import { assertOwnerAccess, assertTaskAccess } from "@/lib/taskAccess";
import { requireWorkloadPlanningActor } from "@/lib/workload/access";
import { commitBalanceSupport, previewBalanceSupport } from "@/lib/workload/balancePreview";
import { workloadCan } from "@/lib/workload/policy";
import { linkScopeTasks, saveScope } from "@/lib/workload/scopes";
import type { SupportDecisionInput } from "@/lib/workload/supportDecisions";
import { todayVN } from "@/lib/workload/timelineDates";
import { queryBalanceChangeRequests, queryBalanceHandoverChoices, queryWeeklyReview } from "@/lib/workload/balanceWeekly";
import { appendSupportReview, recordSupportSignal } from "@/lib/workload/reviews";
import { cancelOwnRequest, createAssignmentRequest, resolveAssignmentRequest } from "@/lib/workload/requests";
import { dispatchWorkloadSettings, type WorkloadSettingsCommand } from "@/lib/workload/settings";
import { workloadDate, workloadFailure, workloadId } from "@/lib/workload/validation";

export async function previewBalanceSupportAction(input: SupportDecisionInput, month: string) {
  return previewBalanceSupport(prisma, await requireFeatureUser("WORKLOAD"), input, month, new Date());
}

export async function applyBalanceSupportAction(input: SupportDecisionInput, month: string) {
  const user = await requireFeatureUser("WORKLOAD");
  if (!input) return workloadFailure.INVALID;
  const result = await commitBalanceSupport(prisma, user, input, month, new Date());
  if (result.ok) revalidatePath("/workload/balance");
  return result;
}

export async function saveBalanceScopeAction(input: Parameters<typeof saveScope>[2]) {
  const user = await requireFeatureUser("WORKLOAD");
  if (!input) return workloadFailure.INVALID;
  const result = await saveScope(prisma, user, input);
  if (result.ok) revalidatePath("/workload/balance");
  return result;
}

export async function linkBalanceScopeTasksAction(input: Parameters<typeof linkScopeTasks>[2]) {
  const user = await requireFeatureUser("WORKLOAD");
  if (!input) return workloadFailure.INVALID;
  const result = await linkScopeTasks(prisma, user, input);
  if (result.ok) revalidatePath("/workload/balance");
  return result;
}

export async function listBalanceScopeTasksAction(programId: string) {
  const user = await requireFeatureUser("WORKLOAD");
  if (!workloadId(programId)) return workloadFailure.INVALID;

  return prisma.$transaction(async (tx) => {
    const ready = await requireWorkloadPlanningActor(tx, user);
    if (!ready.ok) return ready;
    const program = await tx.workloadProgram.findUnique({
      where: { id: programId }, select: { teamId: true },
    });
    if (!program || !workloadCan(true, ready.actor, "MANAGE_SCOPE", { programId, teamId: program.teamId, assigneeUserId: null })) {
      return workloadFailure.FORBIDDEN;
    }
    const on = workloadDate(todayVN());
    const source = await tx.sourceBinding.findFirst({
      where: { programId, kind: "PROJECT", effectiveFrom: { lte: on }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: on } }] },
      orderBy: [{ effectiveFrom: "desc" }, { id: "asc" }], select: { sourceId: true },
    });
    if (!source || !("ok" in await assertOwnerAccess(tx, user, { kind: "PROJECT", id: source.sourceId }, "VIEW"))) {
      return workloadFailure.FORBIDDEN;
    }
    const tasks = await tx.task.findMany({
      where: { projectId: source.sourceId }, orderBy: [{ title: "asc" }, { id: "asc" }], take: 100,
      select: { id: true, title: true },
    });
    const allowed = [];
    for (const task of tasks) {
      if ("task" in await assertTaskAccess(tx, user, task.id, "VIEW")) allowed.push(task);
    }
    return { ok: true as const, value: allowed };
  }, { isolationLevel: "RepeatableRead" });
}

export async function readWeeklyReviewAction(programId: string) {
  return queryWeeklyReview(prisma, await requireFeatureUser("WORKLOAD"), programId, new Date());
}

export async function readBalanceRequestsAction(programId: string) {
  return queryBalanceChangeRequests(prisma, await requireFeatureUser("WORKLOAD"), programId);
}

export async function readHandoverChoicesAction(programId: string, scopeId: string) {
  return queryBalanceHandoverChoices(prisma, await requireFeatureUser("WORKLOAD"), programId, scopeId);
}

export async function appendWeeklyReviewAction(input: Parameters<typeof appendSupportReview>[2]) {
  const user = await requireFeatureUser("WORKLOAD");
  if (!input) return workloadFailure.INVALID;
  const result = await appendSupportReview(prisma, user, input);
  if (result.ok) revalidatePath("/workload/balance");
  return result;
}

export async function addBalanceSignalAction(input: Parameters<typeof recordSupportSignal>[2]) {
  const user = await requireFeatureUser("WORKLOAD");
  if (!input) return workloadFailure.INVALID;
  const result = await recordSupportSignal(prisma, user, input);
  if (result.ok) revalidatePath("/workload/balance");
  return result;
}

export async function createBalanceRequestAction(input: Parameters<typeof createAssignmentRequest>[2]) {
  const user = await requireFeatureUser("WORKLOAD");
  if (!input) return workloadFailure.INVALID;
  const result = await createAssignmentRequest(prisma, user, input);
  if (result.ok) revalidatePath("/workload/balance");
  return result;
}

export async function cancelBalanceRequestAction(input: Parameters<typeof cancelOwnRequest>[2]) {
  const user = await requireFeatureUser("WORKLOAD");
  if (!input) return workloadFailure.INVALID;
  const result = await cancelOwnRequest(prisma, user, input);
  if (result.ok) revalidatePath("/workload/balance");
  return result;
}

export async function resolveBalanceRequestAction(input: Parameters<typeof resolveAssignmentRequest>[2]) {
  const user = await requireFeatureUser("WORKLOAD");
  if (!input) return workloadFailure.INVALID;
  const result = await resolveAssignmentRequest(prisma, user, input);
  if (result.ok) revalidatePath("/workload/balance");
  return result;
}

export async function mutateWorkloadSettingsAction(command: WorkloadSettingsCommand) {
  const result = await dispatchWorkloadSettings(prisma, await requireFeatureUser("WORKLOAD"), command);
  if (result.ok) revalidatePath("/workload", "layout");
  return result;
}

export async function readDemandPlanAction(key: Parameters<typeof queryDemandPlan>[2]) {
  const user = await requireFeatureUser("WORKLOAD");
  if (!key) return workloadFailure.INVALID;
  const result = await queryDemandPlan(prisma, user, key);
  if (!result.ok) return result;
  const ids = [...new Set([...result.value.suggestions, ...result.value.matches].map(({ programId }) => programId))];
  const bindings = await prisma.sourceBinding.findMany({ where: { programId: { in: ids }, kind: "PROJECT" },
    select: { programId: true, sourceId: true }, orderBy: [{ effectiveFrom: "desc" }, { id: "asc" }] });
  const projects = await prisma.project.findMany({ where: { id: { in: bindings.map(({ sourceId }) => sourceId) } }, select: { id: true, name: true } });
  const names = new Map(projects.map(({ id, name }) => [id, name]));
  const sourceNames = Object.fromEntries(ids.map((id) => {
    const project = bindings.find(({ programId }) => programId === id);
    return [id, project ? names.get(project.sourceId) ?? null : null];
  }));
  return { ok: true as const, value: { ...result.value, sourceNames } };
}

export async function mutateDemandPlanAction(command:
  { kind: "save"; input: Parameters<typeof saveDemandPlan>[2] } |
  { kind: "confirm"; input: Parameters<typeof confirmDemandMatch>[2] } |
  { kind: "override"; input: Parameters<typeof saveDemandOverride>[2] }
) {
  const user = await requireFeatureUser("WORKLOAD");
  if (!command?.input) return workloadFailure.INVALID;
  const result = command.kind === "save" ? await saveDemandPlan(prisma, user, command.input)
    : command.kind === "confirm" ? await confirmDemandMatch(prisma, user, command.input)
    : command.kind === "override" ? await saveDemandOverride(prisma, user, command.input) : workloadFailure.INVALID;
  if (result.ok) revalidatePath("/workload/levels");
  return result;
}

export async function readResourceScenariosAction(teamId: string) {
  return queryResourceScenarios(prisma, await requireFeatureUser("WORKLOAD"), teamId);
}

export async function readScenarioBaselineAction(input: Parameters<typeof readScenarioActualBaseline>[2]) {
  return readScenarioActualBaseline(prisma, await requireFeatureUser("WORKLOAD"), input);
}

export async function mutateScenarioAction(command:
  { kind: "save"; input: Parameters<typeof saveResourceScenario>[2] } |
  { kind: "line"; input: Parameters<typeof addScenarioCapacityLine>[2] } |
  { kind: "month"; input: Parameters<typeof setScenarioCapacityMonth>[2] } |
  { kind: "request"; input: Parameters<typeof requestScenarioRealization>[2] } |
  { kind: "realize"; input: Parameters<typeof realizeScenario>[2] }
) {
  const user = await requireFeatureUser("WORKLOAD");
  if (!command?.input) return workloadFailure.INVALID;
  let result;
  switch (command.kind) {
    case "save": result = await saveResourceScenario(prisma, user, command.input); break;
    case "line": result = await addScenarioCapacityLine(prisma, user, command.input); break;
    case "month": result = await setScenarioCapacityMonth(prisma, user, command.input); break;
    case "request": result = await requestScenarioRealization(prisma, user, command.input); break;
    case "realize": result = await realizeScenario(prisma, user, command.input); break;
    default: return workloadFailure.INVALID;
  }
  if (result.ok) revalidatePath("/workload/levels");
  return result;
}
