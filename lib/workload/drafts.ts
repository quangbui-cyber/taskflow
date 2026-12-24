import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Prisma, type Task } from "@prisma/client";
import { assertTaskAccess, isValidAssignee } from "../taskAccess";
import { ownerOrNull } from "../workOwner";
import { authorizeWorkloadTaskPlan, loadWorkloadProgramForTask } from "./access";
import { workloadCan } from "./policy";
import { isDependencyProposalPatch } from "./dependencies";
import { activateDueRevisionTx } from "./revisionActivation";
import { previewChanges, workloadPreviewHash } from "./preview";
import { validateDependencyProposalTx } from "./scheduling";
import { hasExternalTaskAssigneeIssue, normalizeTaskExecutionParty } from "./taskExecutionParty";
import type { DraftPreviewProvider } from "./planningTypes";
import { hasWorkloadPeriodLock } from "./settings";
import { lockCurrentPlanningActor } from "./programAccess";
import { inWorkloadTransaction, type WorkloadWriteDb } from "./programMutation";
import { validatePlanRange } from "./taskPlan";
import { isISODate, todayVN } from "./timelineDates";
import { WORKLOAD_ROLES } from "./types";
import { workloadDate, workloadDay, workloadFailure, workloadId, workloadVersion } from "./validation";

type Tx = Prisma.TransactionClient;
type Session = { id: string };
type ProposalInput = { taskId: string; expectedPlanningVersion: number; effectiveOn: string; requestKey: string; patch: unknown };
type DraftInput = { requestKey: string };
type ProposalDraftChange = DraftInput & { draftId: string; expectedDraftVersion: number; proposalId: string };

const intensities = ["LIGHT", "MEDIUM", "HEAVY"];
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const hasKeys = (value: Record<string, unknown>, allowed: readonly string[]) => Object.keys(value).every((key) => allowed.includes(key));
const planVersion = (value: unknown) => value === 0 || workloadVersion(value);

function validIntervals(value: unknown) {
  if (!Array.isArray(value) || value.length > 100 || !value.every((row) => isRecord(row) &&
    hasKeys(row, ["startsOn", "endsOn", "intensity", "overrideRate", "reason"]) && isISODate(row.startsOn) &&
    isISODate(row.endsOn) && row.startsOn <= row.endsOn &&
    typeof row.intensity === "string" && intensities.includes(row.intensity) &&
    (row.reason === null || typeof row.reason === "string") &&
    (row.overrideRate === null || (typeof row.overrideRate === "number" && Number.isFinite(row.overrideRate) &&
      row.overrideRate >= 0 && row.overrideRate < 100_000_000 && Number(row.overrideRate.toFixed(4)) === row.overrideRate &&
      typeof row.reason === "string" && !!row.reason.trim())))) return false;
  const ordered = [...value].sort((a, b) => a.startsOn.localeCompare(b.startsOn));
  return ordered.every((row, index) => index === 0 || ordered[index - 1].endsOn < row.startsOn);
}

export function isTaskPlanPatch(value: unknown): value is Prisma.InputJsonObject {
  if (!isRecord(value) || !Object.keys(value).length ||
    !hasKeys(value, ["plannedStartOn", "plannedEndOn", "workTypeCode", "participants", "executionParty", "externalPartyName"])) return false;
  if (("executionParty" in value || "externalPartyName" in value) &&
    !normalizeTaskExecutionParty(value.executionParty, value.externalPartyName)) return false;
  if ("plannedStartOn" in value || "plannedEndOn" in value) {
    const { plannedStartOn, plannedEndOn } = value;
    if ((plannedStartOn !== null && typeof plannedStartOn !== "string") ||
      (plannedEndOn !== null && typeof plannedEndOn !== "string") ||
      !validatePlanRange(plannedStartOn, plannedEndOn)) return false;
  }
  if ("workTypeCode" in value && value.workTypeCode !== null && !workloadId(value.workTypeCode)) return false;
  if ("participants" in value) {
    const rows = value.participants;
    if (!Array.isArray(rows) || rows.length > 100 || !rows.every((row) => isRecord(row) &&
      hasKeys(row, ["userId", "role", "intensity", "templateOverrideId", "overrideReason", "intervals"]) &&
      workloadId(row.userId) && WORKLOAD_ROLES.some((role) => role === row.role) &&
      typeof row.intensity === "string" && intensities.includes(row.intensity) &&
      (row.templateOverrideId === null || (workloadId(row.templateOverrideId) &&
        typeof row.overrideReason === "string" && !!row.overrideReason.trim())) &&
      (row.overrideReason === null || typeof row.overrideReason === "string") && validIntervals(row.intervals))) return false;
    if (new Set(rows.map((row) => row.userId)).size !== rows.length) return false;
  }
  return true;
}

export async function planningSnapshot(tx: Tx, task: Task) {
  const participantRows = await tx.taskParticipation.findMany({ where: { taskId: task.id },
    orderBy: { userId: "asc" }, include: { intensityIntervals: { orderBy: { startsOn: "asc" } } } });
  const participants = participantRows.map((row) => ({
    userId: row.userId, role: row.role, intensity: row.intensity, templateOverrideId: row.templateOverrideId,
    overrideReason: row.overrideReason, participationId: row.participationId,
    intervals: row.intensityIntervals.map((item) => ({
      startsOn: workloadDay(item.startsOn), endsOn: workloadDay(item.endsOn), intensity: item.intensity,
      overrideRate: item.overrideRate?.toNumber() ?? null, reason: item.reason,
    })),
  }));
  return {
    projectId: task.projectId, clientId: task.clientId, opportunityId: task.opportunityId, assigneeId: task.assigneeId,
    timelineGroupId: task.timelineGroupId, executionParty: task.executionParty, externalPartyName: task.externalPartyName,
    plannedStartOn: task.plannedStartOn ? workloadDay(task.plannedStartOn) : null,
    plannedEndOn: task.plannedEndOn ? workloadDay(task.plannedEndOn) : null, workTypeCode: task.workTypeCode, participants,
  };
}

function draftKey(actor: Session, kind: string, requestKey: string) {
  return createHash("sha256").update(JSON.stringify([actor.id, kind, requestKey])).digest("hex");
}

export function createTaskPlanProposal(db: WorkloadWriteDb, session: Session, input: ProposalInput) {
  const { taskId, expectedPlanningVersion, effectiveOn, patch } = input;
  if (!workloadId(taskId) || !workloadId(input.requestKey) || !planVersion(expectedPlanningVersion) ||
    !isISODate(effectiveOn) || effectiveOn < todayVN() || !isTaskPlanPatch(patch) && !isDependencyProposalPatch(patch)) {
    return Promise.resolve(workloadFailure.INVALID);
  }
  return inWorkloadTransaction(db, async (tx) => {
    const current = await lockCurrentPlanningActor(tx, session);
    if (!current.ok) return current;
    await tx.$queryRaw`SELECT id FROM "Task" WHERE id = ${taskId} FOR UPDATE`;
    const access = await authorizeWorkloadTaskPlan(tx, session, { action: "SUBMIT_TASK_PLAN", taskId });
    if (!access.ok) return access;
    if (isDependencyProposalPatch(patch) && (patch.successorId !== taskId ||
      !("task" in await assertTaskAccess(tx, access.actor, patch.predecessorId, "VIEW")))) return workloadFailure.FORBIDDEN;
    const idempotencyKey = draftKey(session, "TASK_PROPOSAL", input.requestKey);
    const prior = await tx.taskPlanProposal.findUnique({ where: { idempotencyKey } });
    if (prior) {
      return prior.taskId === taskId && prior.basePlanningVersion === expectedPlanningVersion && workloadDay(prior.effectiveOn) === effectiveOn &&
        isDeepStrictEqual(prior.patch, patch)
        ? { ok: true as const, value: { id: prior.id, version: prior.version, status: prior.status } }
        : workloadFailure.STALE;
    }
    const { task } = access;
    if (task.planningVersion !== expectedPlanningVersion) return workloadFailure.STALE;
    if (isTaskPlanPatch(patch) && "executionParty" in patch) {
      const party = normalizeTaskExecutionParty(patch.executionParty, patch.externalPartyName);
      if (!party || await hasExternalTaskAssigneeIssue(tx, task.owner, party.executionParty, task.assigneeId)) return workloadFailure.INVALID;
    }
    const created = await tx.taskPlanProposal.create({ data: {
      taskId, liveTaskId: taskId, authorId: access.actor.id, basePlanningVersion: task.planningVersion,
      baseTaskUpdatedAt: task.updatedAt, baseRelevantSnapshot: await planningSnapshot(tx, task),
      patch, effectiveOn: workloadDate(effectiveOn), idempotencyKey,
    } });
    return { ok: true as const, value: { id: created.id, version: created.version, status: created.status } };
  });
}

export function createDraft(db: WorkloadWriteDb, session: Session, input: DraftInput) {
  if (!workloadId(input.requestKey)) return Promise.resolve(workloadFailure.INVALID);
  return inWorkloadTransaction(db, async (tx) => {
    const access = await lockCurrentPlanningActor(tx, session);
    if (!access.ok) return access;
    if (!workloadCan(true, access.actor, "CREATE_DRAFT")) return workloadFailure.FORBIDDEN;
    const idempotencyKey = draftKey(session, "PLANNING_DRAFT", input.requestKey);
    const row = await tx.planningDraft.upsert({ where: { idempotencyKey }, update: {},
      create: { ownerId: access.actor.id, idempotencyKey } });
    return { ok: true as const, value: { id: row.id, version: row.version, status: row.status } };
  });
}

export function addProposalToDraft(db: WorkloadWriteDb, session: Session, input: ProposalDraftChange) {
  if (!workloadId(input.draftId) || !workloadId(input.proposalId) || !workloadId(input.requestKey) ||
    !workloadVersion(input.expectedDraftVersion)) return Promise.resolve(workloadFailure.INVALID);
  return inWorkloadTransaction(db, async (tx) => {
    const access = await lockCurrentPlanningActor(tx, session);
    if (!access.ok) return access;
    const draft = await tx.planningDraft.findUnique({ where: { id: input.draftId } });
    if (!draft || draft.ownerId !== access.actor.id) return workloadFailure.FORBIDDEN;
    const proposal = await tx.taskPlanProposal.findUnique({ where: { id: input.proposalId } });
    if (!proposal) return workloadFailure.FORBIDDEN;
    const native = await assertTaskAccess(tx, access.actor, proposal.taskId, "VIEW");
    if (!("task" in native)) return workloadFailure.FORBIDDEN;
    const program = await loadWorkloadProgramForTask(tx, native.task);
    if (!program || !workloadCan(true, access.actor, "EDIT_OWN_DRAFT", { programId: program.id,
      teamId: program.teamId, assigneeUserId: native.task.assigneeId, draftOwnerId: draft.ownerId })) return workloadFailure.FORBIDDEN;
    const idempotencyKey = draftKey(session, "DRAFT_FROM_PROPOSAL", input.requestKey);
    const prior = await tx.draftChange.findUnique({ where: { idempotencyKey } });
    if (prior) return prior.draftId === draft.id && prior.originProposalId === proposal.id
      ? { ok: true as const, value: { id: prior.id, version: prior.version, draftVersion: draft.version } }
      : workloadFailure.STALE;
    const dependency = isDependencyProposalPatch(proposal.patch) ? proposal.patch : null;
    if (dependency && !("task" in await assertTaskAccess(tx, access.actor, dependency.predecessorId, "VIEW"))) return workloadFailure.FORBIDDEN;
    if (draft.status !== "DRAFT" || draft.version !== input.expectedDraftVersion || proposal.status !== "PENDING" ||
      !dependency && !isTaskPlanPatch(proposal.patch) || native.task.planningVersion !== proposal.basePlanningVersion ||
      !isDeepStrictEqual(await planningSnapshot(tx, native.task), proposal.baseRelevantSnapshot)) return workloadFailure.STALE;
    const party = isTaskPlanPatch(proposal.patch) && "executionParty" in proposal.patch;
    const kind = dependency ? "DEPENDENCY" : party ? "EXECUTION_PARTY" : "PLAN";
    const existing = await tx.draftChange.findFirst({ where: { draftId: draft.id, taskId: proposal.taskId, kind, status: "PENDING" }, select: { id: true } });
    if (existing) return workloadFailure.STALE;
    const row = await tx.draftChange.create({ data: {
      draftId: draft.id, taskId: proposal.taskId, liveTaskId: proposal.liveTaskId, kind,
      originProposalId: proposal.id, originAuthorId: proposal.authorId, basePlanningVersion: proposal.basePlanningVersion,
      baseTaskUpdatedAt: proposal.baseTaskUpdatedAt, baseRelevantSnapshot: proposal.baseRelevantSnapshot as Prisma.InputJsonObject,
      patch: dependency ?? (proposal.patch as Prisma.InputJsonObject), effectiveOn: proposal.effectiveOn, idempotencyKey,
    } });
    const parent = await tx.planningDraft.update({ where: { id: draft.id, version: draft.version }, data: { version: { increment: 1 } } });
    return { ok: true as const, value: { id: row.id, version: row.version, draftVersion: parent.version } };
  });
}

export async function authorizeSelectedDraftChangesTx(
  tx: Tx, session: Session, draftId: string, selectedIds: readonly string[], expectedDraftVersion: number, allowPartial = false,
) {
  if (!workloadId(draftId) || !workloadVersion(expectedDraftVersion) || !Array.isArray(selectedIds) || !selectedIds.length ||
    selectedIds.length > 100 || !selectedIds.every(workloadId) || new Set(selectedIds).size !== selectedIds.length) return workloadFailure.INVALID;
  const current = await lockCurrentPlanningActor(tx, session);
  if (!current.ok) return current;
  await tx.$queryRaw`SELECT id FROM "PlanningDraft" WHERE id = ${draftId} FOR UPDATE`;
  const draft = await tx.planningDraft.findUnique({ where: { id: draftId } });
  if (!draft || draft.ownerId !== current.actor.id) return workloadFailure.FORBIDDEN;
  if (!["DRAFT", "PARTIALLY_APPLIED"].includes(draft.status) || draft.version !== expectedDraftVersion) return workloadFailure.STALE;
  const changes = await tx.draftChange.findMany({
    where: { draftId, id: { in: [...selectedIds] }, status: "PENDING" }, orderBy: { id: "asc" },
  });
  if (changes.length !== selectedIds.length) return workloadFailure.STALE;
  const taskIds = [...new Set(changes.map((change) => change.taskId))].sort();
  await tx.$queryRaw(Prisma.sql`SELECT id FROM "Task" WHERE id IN (${Prisma.join(taskIds)}) ORDER BY id FOR UPDATE`);
  const rejected: { changeId: string; code: string }[] = [];
  const failedTasks = new Set<string>();
  for (const change of changes) {
    const allowed = await authorizeWorkloadTaskPlan(tx, session, { action: "APPLY_DRAFT_CHANGE", changeId: change.id });
    const failure = !allowed.ok ? allowed : allowed.task.planningVersion !== change.basePlanningVersion ||
      !isDeepStrictEqual(await planningSnapshot(tx, allowed.task), change.baseRelevantSnapshot) ? workloadFailure.STALE : null;
    if (failure) {
      if (!allowPartial) return failure;
      rejected.push({ changeId: change.id, code: failure.code });
      failedTasks.add(change.taskId);
    }
  }
  const eligible = changes.filter(({ taskId }) => !failedTasks.has(taskId));
  for (const change of changes) if (failedTasks.has(change.taskId) && !rejected.some(({ changeId }) => changeId === change.id)) {
    rejected.push({ changeId: change.id, code: "TASK_GROUP_BLOCKED" });
  }
  return { ok: true as const, draft, changes: eligible, allChanges: changes, rejected, actor: current.actor };
}

type DirectDraftInput = Omit<ProposalInput, "requestKey"> & DraftInput & { draftId: string; expectedDraftVersion: number };

export function addDraftChange(db: WorkloadWriteDb, session: Session, input: DirectDraftInput) {
  const { draftId, taskId, effectiveOn, expectedPlanningVersion, expectedDraftVersion, patch } = input;
  if (!workloadId(draftId) || !workloadId(taskId) || !workloadId(input.requestKey) || !workloadVersion(expectedDraftVersion) ||
    !planVersion(expectedPlanningVersion) || !isISODate(effectiveOn) || effectiveOn < todayVN() || !isTaskPlanPatch(patch)) {
    return Promise.resolve(workloadFailure.INVALID);
  }
  return inWorkloadTransaction(db, async (tx) => {
    const access = await lockCurrentPlanningActor(tx, session);
    if (!access.ok) return access;
    const draft = await tx.planningDraft.findUnique({ where: { id: draftId } });
    if (!draft || draft.ownerId !== access.actor.id) return workloadFailure.FORBIDDEN;
    const native = await assertTaskAccess(tx, access.actor, taskId, "VIEW");
    if (!("task" in native)) return workloadFailure.FORBIDDEN;
    const program = await loadWorkloadProgramForTask(tx, native.task);
    if (!program || !workloadCan(true, access.actor, "EDIT_OWN_DRAFT", { programId: program.id,
      teamId: program.teamId, assigneeUserId: native.task.assigneeId, draftOwnerId: draft.ownerId })) return workloadFailure.FORBIDDEN;
    const idempotencyKey = draftKey(session, "DRAFT_DIRECT_CHANGE", input.requestKey);
    const existing = await tx.draftChange.findUnique({ where: { idempotencyKey } });
    if (existing) return existing.draftId === draftId && existing.taskId === taskId && existing.originProposalId === null &&
      isDeepStrictEqual(existing.patch, patch) && workloadDay(existing.effectiveOn) === effectiveOn &&
      existing.basePlanningVersion === expectedPlanningVersion
      ? { ok: true as const, value: { id: existing.id, version: existing.version, draftVersion: draft.version } } : workloadFailure.STALE;
    if (draft.version !== expectedDraftVersion || draft.status !== "DRAFT" ||
      native.task.planningVersion !== expectedPlanningVersion ||
      await tx.draftChange.findFirst({ where: { draftId, taskId, status: "PENDING" }, select: { id: true } })) return workloadFailure.STALE;
    const row = await tx.draftChange.create({ data: {
      draftId, taskId, liveTaskId: taskId, kind: "PLAN", originAuthorId: access.actor.id, basePlanningVersion: expectedPlanningVersion,
      baseTaskUpdatedAt: native.task.updatedAt, baseRelevantSnapshot: await planningSnapshot(tx, native.task),
      patch, effectiveOn: workloadDate(effectiveOn), idempotencyKey,
    } });
    const parent = await tx.planningDraft.update({ where: { id: draft.id, version: draft.version }, data: { version: { increment: 1 } } });
    return { ok: true as const, value: { id: row.id, version: row.version, draftVersion: parent.version } };
  });
}

type SaveDraftInput = DraftInput & { draftId: string; expectedDraftVersion: number; changeId: string;
  expectedChangeVersion: number; patch: unknown; effectiveOn: string };

export function saveDraft(db: WorkloadWriteDb, session: Session, input: SaveDraftInput) {
  const { draftId, changeId, patch, effectiveOn, expectedChangeVersion, expectedDraftVersion } = input;
  if (![draftId, changeId, input.requestKey].every(workloadId) || !workloadVersion(expectedChangeVersion) ||
    !workloadVersion(expectedDraftVersion) || !isISODate(effectiveOn) || effectiveOn < todayVN() || !isTaskPlanPatch(patch)) {
    return Promise.resolve(workloadFailure.INVALID);
  }
  return inWorkloadTransaction(db, async (tx) => {
    const access = await lockCurrentPlanningActor(tx, session);
    if (!access.ok) return access;
    const change = await tx.draftChange.findUnique({ where: { id: changeId, draftId }, include: { draft: true } });
    if (!change || change.draft.ownerId !== access.actor.id) return workloadFailure.FORBIDDEN;
    const native = await assertTaskAccess(tx, access.actor, change.taskId, "VIEW");
    if (!("task" in native)) return workloadFailure.FORBIDDEN;
    const program = await loadWorkloadProgramForTask(tx, native.task);
    if (!program || !workloadCan(true, access.actor, "EDIT_OWN_DRAFT", { programId: program.id, teamId: program.teamId,
      assigneeUserId: native.task.assigneeId, draftOwnerId: change.draft.ownerId })) return workloadFailure.FORBIDDEN;
    const key = draftKey(session, "DRAFT_CHANGE_EDITED", input.requestKey);
    const prior = await tx.workloadAudit.findUnique({ where: { idempotencyKey: key } });
    const hash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
    if (prior) {
      const data = prior.after;
      return isRecord(data) && data.hash === hash && isRecord(data.receipt) && prior.entityId === changeId &&
        prior.actorId === access.actor.id && prior.kind === "DRAFT_CHANGE_EDITED"
        ? { ok: true as const, value: data.receipt as { id: string; version: number; draftVersion: number } } : workloadFailure.STALE;
    }
    if (change.status !== "PENDING" || !["DRAFT", "PARTIALLY_APPLIED"].includes(change.draft.status) ||
      change.kind !== "PLAN" || change.version !== expectedChangeVersion || change.draft.version !== expectedDraftVersion ||
      native.task.planningVersion !== change.basePlanningVersion ||
      !isDeepStrictEqual(await planningSnapshot(tx, native.task), change.baseRelevantSnapshot)) return workloadFailure.STALE;
    if (change.originProposalId) {
      const proposal = await tx.taskPlanProposal.findUnique({ where: { id: change.originProposalId }, select: { status: true, authorId: true, taskId: true } });
      if (!proposal || proposal.status !== "PENDING" || proposal.authorId !== change.originAuthorId || proposal.taskId !== change.taskId) {
        return workloadFailure.STALE;
      }
    }
    const row = await tx.draftChange.update({ where: { id: changeId, version: change.version },
      data: { effectiveOn: workloadDate(effectiveOn), patch, version: { increment: 1 } } });
    const parent = await tx.planningDraft.update({ where: { id: draftId, version: change.draft.version }, data: { version: { increment: 1 } } });
    const receipt = { id: row.id, version: row.version, draftVersion: parent.version };
    await tx.workloadAudit.create({ data: { actorId: access.actor.id, entityType: "DRAFT_CHANGE", entityId: changeId,
      kind: "DRAFT_CHANGE_EDITED", idempotencyKey: key,
      before: { patch: change.patch, effectiveOn: workloadDay(change.effectiveOn) }, after: { hash, receipt, patch, effectiveOn } } });
    return { ok: true as const, value: receipt };
  });
}

export function withdrawTaskPlanProposal(
  db: WorkloadWriteDb, session: Session, input: { proposalId: string; expectedVersion: number },
) {
  if (!workloadId(input.proposalId) || !workloadVersion(input.expectedVersion)) return Promise.resolve(workloadFailure.INVALID);
  return inWorkloadTransaction(db, async (tx) => {
    const current = await lockCurrentPlanningActor(tx, session);
    if (!current.ok) return current;
    const owner = await tx.taskPlanProposal.findUnique({ where: { id: input.proposalId } });
    if (!owner || owner.authorId !== current.actor.id) return workloadFailure.FORBIDDEN;
    if (owner.status === "CANCELLED" && owner.version === input.expectedVersion + 1) {
      return { ok: true as const, value: { id: owner.id, version: owner.version, status: owner.status } };
    }
    const allowed = await authorizeWorkloadTaskPlan(tx, session, { action: "CANCEL_OWN_TASK_PLAN", proposalId: owner.id });
    if (!allowed.ok) return allowed;
    if (owner.version !== input.expectedVersion) return workloadFailure.STALE;
    const updated = await tx.taskPlanProposal.update({ where: { id: owner.id, status: "PENDING", version: owner.version },
      data: { status: "CANCELLED", version: { increment: 1 } } });
    return { ok: true as const, value: { id: updated.id, version: updated.version, status: updated.status } };
  });
}

export function cancelPlanningDraft(
  db: WorkloadWriteDb, session: Session, input: { draftId: string; expectedVersion: number },
) {
  if (!workloadId(input.draftId) || !workloadVersion(input.expectedVersion)) return Promise.resolve(workloadFailure.INVALID);
  return inWorkloadTransaction(db, async (tx) => {
    const current = await lockCurrentPlanningActor(tx, session);
    if (!current.ok) return current;
    const draft = await tx.planningDraft.findUnique({ where: { id: input.draftId } });
    if (!draft || draft.ownerId !== current.actor.id) return workloadFailure.FORBIDDEN;
    if (draft.status === "CANCELLED" && draft.version === input.expectedVersion + 1) {
      return { ok: true as const, value: { id: draft.id, version: draft.version, status: draft.status } };
    }
    if (draft.version !== input.expectedVersion || !["DRAFT", "PARTIALLY_APPLIED"].includes(draft.status)) return workloadFailure.STALE;
    await tx.draftChange.updateMany({ where: { draftId: draft.id, status: "PENDING" },
      data: { status: "CANCELLED", version: { increment: 1 } } });
    const cancelled = await tx.planningDraft.update({ where: { id: draft.id, version: draft.version },
      data: { status: "CANCELLED", version: { increment: 1 } } });
    return { ok: true as const, value: { id: cancelled.id, version: cancelled.version, status: cancelled.status } };
  });
}

type ApplyDraftInput = DraftInput & {
  draftId: string; expectedDraftVersion: number; selectedChangeIds: readonly string[]; previewToken: string;
};
type DraftSelectionInput = Pick<ApplyDraftInput, "draftId" | "expectedDraftVersion" | "selectedChangeIds">;
type ApprovalOutcome = { changeId: string; code: string };
type ApprovalReceipt = {
  draftId: string; version: number; revisionIds: string[]; status: "APPLIED" | "PARTIALLY_APPLIED";
  outcomes: ApprovalOutcome[];
};
type AuthorizedSelection = Extract<Awaited<ReturnType<typeof authorizeSelectedDraftChangesTx>>, { ok: true }>;
const previewRequired = { ok: false, code: "PREVIEW_REQUIRED", message: "Cần chạy bản xem trước trước khi xác nhận" } as const;
const planningConflict = { ok: false, code: "CONFLICT", message: "Các thay đổi đã chọn còn xung đột" } as const;

async function prepareDraftGroups(tx: Tx, selection: AuthorizedSelection, asOf: Date) {
  const rejected = [...selection.rejected];
  const groups = Map.groupBy(selection.changes, ({ taskId }) => taskId);
  const candidates = [];
  for (const [taskId, rows] of groups) {
    const [first] = rows;
    const effectiveOn = workloadDay(first.effectiveOn);
    const reject = (code: string) => rejected.push(...rows.map(({ id }) => ({ changeId: id, code })));
    if (effectiveOn < todayVN(asOf) || rows.some((row) => workloadDay(row.effectiveOn) !== effectiveOn)) {
      reject("CONFLICT");
      continue;
    }
    const task = await tx.task.findUniqueOrThrow({ where: { id: taskId } });
    const program = await loadWorkloadProgramForTask(tx, task);
    const base = first.baseRelevantSnapshot;
    if (!program || !isRecord(base) || !Array.isArray(base.participants)) {
      reject("STALE");
      continue;
    }
    const patch: Record<string, Prisma.InputJsonValue | null | undefined> = {};
    const dependencies = [];
    const origins: { id: string; authorId: string }[] = [];
    let issue: string | null = null;
    for (const row of rows) {
      if (row.originProposalId) {
        const original = await tx.taskPlanProposal.findUnique({ where: { id: row.originProposalId } });
        if (!original || original.status !== "PENDING" || original.authorId !== row.originAuthorId ||
          original.taskId !== taskId || original.authorId === selection.actor.id) {
          issue = "FORBIDDEN";
          break;
        }
        origins.push({ id: original.id, authorId: original.authorId });
      }
      if (row.kind === "DEPENDENCY") {
        if (!isDependencyProposalPatch(row.patch) || row.patch.successorId !== taskId || !row.originProposalId) {
          issue = "INVALID";
          break;
        }
        const checked = await validateDependencyProposalTx(tx, selection.actor, row.patch, effectiveOn, "EDIT");
        if (!checked.ok) {
          issue = checked.code;
          break;
        }
        dependencies.push(row.patch);
      } else if (isTaskPlanPatch(row.patch)) {
        for (const [key, value] of Object.entries(row.patch)) {
          if (key in patch && !isDeepStrictEqual(patch[key], value)) issue = "CONFLICT";
          patch[key] = value;
        }
      } else issue = "INVALID";
      if (issue) break;
    }
    if (issue) {
      reject(issue);
      continue;
    }
    const owner = ownerOrNull(task);
    if (!owner) {
      reject("INVALID");
      continue;
    }
    const party = normalizeTaskExecutionParty(patch.executionParty, patch.externalPartyName)
      ?? { executionParty: task.executionParty, externalPartyName: task.externalPartyName };
    if (patch.executionParty !== undefined &&
      await hasExternalTaskAssigneeIssue(tx, owner, party.executionParty, task.assigneeId)) {
      reject("FORBIDDEN");
      continue;
    }
    const baseline = await tx.taskPlanRevision.findFirst({ where: { taskId, status: "APPLIED", validTo: null },
      select: { validFrom: true } });
    if (!baseline?.validFrom || baseline.validFrom > first.effectiveOn ||
      await tx.taskPlanRevision.findFirst({ where: { taskId, status: "APPROVED_FUTURE" }, select: { id: true } })) {
      reject("CONFLICT");
      continue;
    }
    const date = (value: Prisma.InputJsonValue | null | undefined, existing: Date | null) =>
      typeof value === "string" ? workloadDate(value) : value === null ? null : existing;
    const plannedStartOn = date(patch.plannedStartOn, task.plannedStartOn);
    const plannedEndOn = date(patch.plannedEndOn, task.plannedEndOn);
    const through = [task.plannedEndOn, plannedEndOn].reduce<Date>((latest, day) =>
      day && day > latest ? day : latest, first.effectiveOn);
    if (await hasWorkloadPeriodLock(tx, first.effectiveOn, through)) {
      reject("PERIOD_LOCKED");
      continue;
    }
    const participants = Array.isArray(patch.participants) ? patch.participants : base.participants;
    if (Array.isArray(patch.participants)) {
      const ids = participants.map((row) => (row as { userId: string }).userId);
      if (await tx.user.count({ where: { id: { in: ids }, isActive: true, deletedAt: null } }) !== ids.length ||
        !(await Promise.all(ids.map((userId) => isValidAssignee(tx, owner, userId)))).every(Boolean)) {
        reject("FORBIDDEN");
        continue;
      }
    }
    candidates.push({ task, program, rows, patch, party, dependencies, effectiveOn, through, plannedStartOn, plannedEndOn,
      participants, base, origins });
  }
  return { candidates, rejected };
}

type DraftGroupPlan = Awaited<ReturnType<typeof prepareDraftGroups>>;
async function checkDraftPreview(
  tx: Tx, session: Session, input: DraftSelectionInput, plan: DraftGroupPlan, asOf: Date, provider?: DraftPreviewProvider,
) {
  const changes = plan.candidates.filter(({ patch }) => Object.keys(patch).length > 0)
    .map(({ rows, task, patch, effectiveOn }) => ({ id: rows[0].id, taskId: task.id, effectiveOn, patch, version: rows[0].version }));
  const currentSourceVersions = plan.candidates.flatMap(({ rows, task, program }) => rows.map((change) => ({
    changeId: change.id, changeVersion: change.version, taskId: task.id, planningVersion: task.planningVersion,
    programId: program.id, programVersion: program.version,
  })));
  if (provider) {
    const result = await provider({ changes, currentSourceVersions, selectedIds: input.selectedChangeIds, actorId: session.id });
    return { ok: true as const, value: { ...result, rejected: plan.rejected, warnings: [], comparison: [], estimates: [] } };
  }
  const from = plan.candidates.map(({ effectiveOn }) => effectiveOn).sort()[0];
  const to = plan.candidates.map(({ through }) => workloadDay(through)).sort().at(-1);
  const preview = changes.length && from && to ? await previewChanges(tx, session, { changes, from, to, asOf,
    selectedIds: changes.map(({ id }) => id) }) : null;
  if (preview && !preview.ok) return preview;
  const value = preview?.value;
  const conflicts = value?.conflicts ?? [];
  return { ok: true as const, value: {
    hash: workloadPreviewHash({ draftId: input.draftId, expectedDraftVersion: input.expectedDraftVersion,
      selectedIds: [...input.selectedChangeIds].sort(), actorId: session.id, on: todayVN(asOf), currentSourceVersions,
      deps: plan.candidates.map(({ task, dependencies }) => [task.id, dependencies]),
      rejected: plan.rejected, preview: value?.hash ?? null }),
    coverage: value?.coverage ?? "UNCONFIGURED" as const, conflicts, rejected: plan.rejected,
    warnings: value?.warnings ?? [], comparison: value?.comparison ?? [], estimates: value?.estimates ?? [],
  } };
}

export function previewDraftSelection(db: WorkloadWriteDb, session: Session, input: DraftSelectionInput, asOf = new Date()) {
  return inWorkloadTransaction(db, async (tx) => {
    const selection = await authorizeSelectedDraftChangesTx(tx, session, input.draftId, input.selectedChangeIds,
      input.expectedDraftVersion, true);
    if (!selection.ok) return selection;
    const plan = await prepareDraftGroups(tx, selection, asOf);
    return checkDraftPreview(tx, session, input, plan, asOf);
  });
}

export function applySelectedDraft(db: WorkloadWriteDb, session: Session, input: ApplyDraftInput, provider?: DraftPreviewProvider) {
  if (!workloadId(input.requestKey) || !workloadId(input.draftId) || !workloadVersion(input.expectedDraftVersion) ||
    !Array.isArray(input.selectedChangeIds) || input.selectedChangeIds.length > 100 || !input.selectedChangeIds.length ||
    !input.selectedChangeIds.every(workloadId) || new Set(input.selectedChangeIds).size !== input.selectedChangeIds.length) {
    return Promise.resolve(workloadFailure.INVALID);
  }
  if (!workloadId(input.previewToken)) return Promise.resolve(previewRequired);
  return inWorkloadTransaction(db, async (tx) => {
    const current = await lockCurrentPlanningActor(tx, session);
    if (!current.ok) return current;
    const key = draftKey(session, "DRAFT_CONFIRMED", input.requestKey);
    const selectedIds = [...input.selectedChangeIds].sort();
    const hash = workloadPreviewHash({ draftId: input.draftId, version: input.expectedDraftVersion, selectedIds, preview: input.previewToken });
    const previous = await tx.workloadAudit.findUnique({ where: { idempotencyKey: key } });
    if (previous) {
      const data = previous.after;
      return isRecord(data) && isRecord(data.receipt) && data.hash === hash && previous.actorId === current.actor.id &&
        previous.entityId === input.draftId && previous.kind === "DRAFT_CONFIRMED"
        ? { ok: true as const, value: data.receipt as ApprovalReceipt } : workloadFailure.STALE;
    }
    const selection = await authorizeSelectedDraftChangesTx(tx, session, input.draftId, selectedIds, input.expectedDraftVersion, !provider);
    if (!selection.ok) return selection;
    const asOf = new Date();
    const plan = await prepareDraftGroups(tx, selection, asOf);
    const programIds = [...new Set(plan.candidates.map(({ program }) => program.id))].sort();
    if (programIds.length) {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM "WorkloadProgram" WHERE id IN (${Prisma.join(programIds)}) ORDER BY id FOR UPDATE`);
    }
    const checked = await checkDraftPreview(tx, session, input, plan, asOf, provider);
    if (!checked.ok) return checked;
    if (checked.value.hash !== input.previewToken) return workloadFailure.STALE;
    const blocked = new Map([...plan.rejected, ...checked.value.conflicts].map(({ changeId, code }) => [changeId, code]));
    const selectedTasks = [...new Set(selection.allChanges.map(({ taskId }) => taskId))];
    const deniedTasks = new Set(selection.allChanges.filter(({ id }) => blocked.has(id)).map(({ taskId }) => taskId));
    if (deniedTasks.size && selectedTasks.length > 1) {
      const edges = await tx.taskDependency.findMany({ where: { predecessorId: { in: selectedTasks }, successorId: { in: selectedTasks } },
        select: { predecessorId: true, successorId: true } });
      const linked = [...edges, ...plan.candidates.flatMap(({ dependencies }) => dependencies)];
      for (let size = 0; size !== deniedTasks.size; ) {
        size = deniedTasks.size;
        for (const { predecessorId, successorId } of linked) if (deniedTasks.has(predecessorId) || deniedTasks.has(successorId)) {
          deniedTasks.add(predecessorId);
          deniedTasks.add(successorId);
        }
      }
    }
    const outcomes = [...plan.rejected];
    const candidates = plan.candidates.filter(({ rows, task }) => {
      if (!deniedTasks.has(task.id)) return true;
      const code = rows.map(({ id }) => blocked.get(id)).find(Boolean) ?? "DEPENDENT_GROUP_BLOCKED";
      outcomes.push(...rows.map(({ id }) => ({ changeId: id, code })));
      return false;
    });
    if (!candidates.length) {
      const codes = new Set(outcomes.map(({ code }) => code));
      const code = codes.size === 1 ? [...codes][0] : null;
      return code && Object.hasOwn(workloadFailure, code) ? workloadFailure[code as keyof typeof workloadFailure] : planningConflict;
    }
    const revisionIds = [];
    for (const group of candidates) {
      const { task, program, rows, patch, participants, party, plannedStartOn, plannedEndOn, base, origins, dependencies } = group;
      const primary = origins[0];
      const revision = await tx.taskPlanRevision.create({ data: {
        taskId: task.id, liveTaskId: task.id, proposedFrom: rows[0].effectiveOn, status: "APPROVED_FUTURE", provenance: "PROPOSAL",
        ...party, plannedStartOn, plannedEndOn,
        workTypeCode: typeof patch.workTypeCode === "string" ? patch.workTypeCode : patch.workTypeCode === null ? null : task.workTypeCode,
        participantsSnapshot: participants as Prisma.InputJsonArray, sourceProposalId: primary?.id ?? null,
        originAuthorId: primary?.authorId ?? null, approvedBy: selection.actor.id, basePlanningVersion: task.planningVersion,
        baseRelevantSnapshot: { ...(base as Prisma.InputJsonObject), workloadProgramId: program.id,
          ...(origins.length > 1 ? { additionalProposals: origins.slice(1) } : {}),
          ...(dependencies.length ? { dependencyChanges: dependencies } : {}),
        },
      } });
      for (const origin of origins) await tx.taskPlanProposal.update({
        where: { id: origin.id, authorId: origin.authorId, status: "PENDING" }, data: { status: "APPROVED", version: { increment: 1 } },
      });
      const activated = group.effectiveOn === todayVN(asOf) ? await activateDueRevisionTx(tx,
        { taskId: task.id, asOf, activationKey: "approve:" + revision.id }) : null;
      const applied = !activated || activated.status === "APPLIED";
      for (const change of rows) {
        await tx.draftApproval.create({ data: { changeId: change.id, actorId: selection.actor.id,
          grantSnapshot: { programId: program.id, teamId: program.teamId, programVersion: program.version,
            previewHash: checked.value.hash, coverage: checked.value.coverage },
          idempotencyKey: draftKey(session, "CHANGE_CONFIRMED", change.id) } });
        await tx.draftChange.update({ where: { id: change.id, version: change.version, status: "PENDING" },
          data: { status: applied ? "APPLIED" : "CONFLICT", version: { increment: 1 } } });
        outcomes.push({ changeId: change.id, code: activated?.status ?? "APPROVED_FUTURE" });
      }
      revisionIds.push(revision.id);
    }
    const incomplete = await tx.draftChange.count({ where: { draftId: input.draftId, status: { in: ["PENDING", "CONFLICT"] } } });
    const status: ApprovalReceipt["status"] = incomplete ? "PARTIALLY_APPLIED" : "APPLIED";
    const updated = await tx.planningDraft.update({ where: { id: input.draftId, version: input.expectedDraftVersion },
      data: { status, version: { increment: 1 } } });
    const receipt: ApprovalReceipt = { draftId: updated.id, version: updated.version, status, revisionIds, outcomes };
    await tx.workloadAudit.create({ data: { actorId: selection.actor.id, entityType: "PLANNING_DRAFT", entityId: updated.id,
      idempotencyKey: key, kind: "DRAFT_CONFIRMED", before: { version: input.expectedDraftVersion },
      after: { hash, receipt } } });
    return { ok: true as const, value: receipt };
  });
}
