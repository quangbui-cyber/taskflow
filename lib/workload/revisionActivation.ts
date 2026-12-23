import { lockStepParentTx, updateStepShellTx } from "./taskStepsService";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Prisma, type TaskPlanRevision } from "@prisma/client";
import { assertTaskAccess, isValidAssignee } from "../taskAccess";
import { ownerOrNull } from "../workOwner";
import { loadWorkloadActorFrom, loadWorkloadProgramForTask } from "./access";
import { isTaskPlanPatch, planningSnapshot } from "./drafts";
import { isDependencyProposalPatch, MAX_TIMELINE_EDGES, type DependencyProposalPatch } from "./dependencies";
import { evaluateMilestoneConstraints } from "./milestoneConstraints";
import { validateDependencyProposalTx } from "./scheduling";
import { hasExternalTaskAssigneeIssue, normalizeTaskExecutionParty } from "./taskExecutionParty";
import { workloadCan } from "./policy";
import { requireWorkloadPlanningReady } from "./revisionBootstrap";
import { hasWorkloadPeriodLock, lockWorkloadSettingsTx } from "./settings";
import { addDays, todayVN } from "./timelineDates";
import { workloadDate, workloadDay, workloadId } from "./validation";
import { workloadPlanningEnabled } from "../features";

type Tx = Prisma.TransactionClient;
type ActivationFailure = "APPROVER_REVOKED" | "AUTHOR_CHANGED" | "SOURCE_CHANGED" | "PERIOD_LOCKED" | "BASELINE_MISSING" | "PARTICIPANT_CHANGED" | "DEPENDENCY_CHANGED" | "MILESTONE_CHANGED";
type Participant = {
  userId: string; role: "LEAD" | "SUPPORT" | "SUPERVISE"; intensity: "LIGHT" | "MEDIUM" | "HEAVY";
  templateOverrideId: string | null; overrideReason: string | null; participationId?: string | null;
  intervals: { startsOn: string; endsOn: string; intensity: Participant["intensity"]; overrideRate: number | null; reason: string | null }[];
};
const record = (data: unknown): data is Record<string, unknown> => !!data && typeof data === "object" && !Array.isArray(data);

function getParticipants(snapshot: Prisma.JsonValue): Participant[] | null {
  if (!Array.isArray(snapshot) || !snapshot.every((row): row is Prisma.JsonObject => record(row))) return null;
  const payload = snapshot.map(({ participationId: _participationId, ...fields }) => {
    void _participationId;
    return fields;
  });
  return isTaskPlanPatch({ participants: payload }) ? snapshot as Participant[] : null;
}

export async function activateDueRevisionTx(
  tx: Tx, input: { taskId: string; asOf: Date; activationKey: string },
) {
  if (!workloadId(input.taskId) || !workloadId(input.activationKey) || !Number.isFinite(input.asOf.getTime())) {
    throw new Error("Invalid workload activation input");
  }
  if (!workloadPlanningEnabled() || !(await requireWorkloadPlanningReady(tx)).ok) return { status: "DISABLED" } as const;
  await lockWorkloadSettingsTx(tx);
  const date = workloadDate(todayVN(input.asOf));
  const due = await tx.taskPlanRevision.findFirst({
    where: { taskId: input.taskId, status: "APPROVED_FUTURE", proposedFrom: { lte: date } },
    orderBy: [{ proposedFrom: "asc" }, { id: "asc" }],
  });
  if (!due || !due.approvedBy) return { status: "NO_DUE_REVISION" } as const;
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${due.approvedBy} FOR SHARE`;
  const step = await tx.task.findUnique({ where: { id: input.taskId }, select: { parentTaskId: true } });
  if (step) await lockStepParentTx(tx, step);
  await tx.$queryRaw`SELECT id FROM "Task" WHERE id = ${input.taskId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "TaskPlanRevision" WHERE id = ${due.id} FOR UPDATE`;
  const key = "revision:" + createHash("sha256").update(JSON.stringify([due.id, input.activationKey])).digest("hex");
  const approver = due.approvedBy;

  const audit = (kind: string, after: Prisma.InputJsonObject) => tx.workloadAudit.create({ data: {
    actorId: approver, kind, entityType: "TASK_PLAN_REVISION", entityId: due.id, idempotencyKey: key,
    before: { status: "APPROVED_FUTURE", proposedFrom: workloadDay(due.proposedFrom) }, after,
  } });
  const review = async (reason: ActivationFailure) => {
    await tx.taskPlanRevision.update({ where: { id: due.id, version: due.version, status: "APPROVED_FUTURE" },
      data: { status: "NEEDS_REVIEW", version: { increment: 1 }, activationKey: key } });
    await audit("REVISION_NEEDS_REVIEW", { reason, asOf: workloadDay(date), status: "NEEDS_REVIEW" });
    return { status: "NEEDS_REVIEW", revisionId: due.id, reason } as const;
  };

  const actor = await loadWorkloadActorFrom(tx, { id: approver });
  if (!actor) return review("APPROVER_REVOKED");
  if (due.originAuthorId === approver) return review("AUTHOR_CHANGED");
  if (due.sourceProposalId) {
    const proposal = await tx.taskPlanProposal.findUnique({ where: { id: due.sourceProposalId },
      select: { authorId: true, taskId: true, status: true } });
    if (!proposal || proposal.authorId !== due.originAuthorId || proposal.authorId === approver ||
      proposal.taskId !== due.taskId || proposal.status !== "APPROVED") return review("AUTHOR_CHANGED");
  }
  const snapshot = due.baseRelevantSnapshot;
  if (!record(snapshot)) return review("SOURCE_CHANGED");
  const task = await tx.task.findUnique({ where: { id: due.taskId } });
  if (!task || task.planningVersion !== due.basePlanningVersion) return review("SOURCE_CHANGED");
  const { workloadProgramId, dependencyChanges, additionalProposals, ...expectedFields } = snapshot;
  if (additionalProposals !== undefined) {
    if (!Array.isArray(additionalProposals) || !additionalProposals.every((item) => record(item) &&
      workloadId(item.id) && workloadId(item.authorId) && item.authorId !== approver)) return review("AUTHOR_CHANGED");
    for (const origin of additionalProposals as { id: string; authorId: string }[]) {
      if (!await tx.taskPlanProposal.findFirst({ where: { id: origin.id, authorId: origin.authorId,
        taskId: due.taskId, status: "APPROVED" }, select: { id: true } })) return review("AUTHOR_CHANGED");
    }
  }
  if (!isDeepStrictEqual(await planningSnapshot(tx, task), expectedFields)) return review("SOURCE_CHANGED");
  const owner = ownerOrNull(task);
  const program = await loadWorkloadProgramForTask(tx, task);
  if (!owner || !program || program.id !== workloadProgramId) return review("SOURCE_CHANGED");
  await tx.$queryRaw`SELECT id FROM "WorkloadProgram" WHERE id = ${program.id} FOR UPDATE`;
  const native = await assertTaskAccess(tx, actor, due.taskId, "EDIT");
  if (!("task" in native) || !workloadCan(true, actor, "APPLY_DRAFT_CHANGE", {
    programId: program.id, teamId: program.teamId, assigneeUserId: task.assigneeId,
    hasProposal: due.sourceProposalId !== null, requestAuthorUserId: due.originAuthorId, requestStatus: "PENDING",
  })) return review("APPROVER_REVOKED");

  const party = normalizeTaskExecutionParty(due.executionParty, due.externalPartyName)
    ?? { executionParty: task.executionParty, externalPartyName: task.externalPartyName };
  if (await hasExternalTaskAssigneeIssue(tx, owner, party.executionParty, task.assigneeId)) return review("PARTICIPANT_CHANGED");
  const proposedEdges: DependencyProposalPatch[] = [];
  if (dependencyChanges !== undefined) {
    if (!Array.isArray(dependencyChanges) || !dependencyChanges.every(isDependencyProposalPatch)) return review("DEPENDENCY_CHANGED");
    for (const change of dependencyChanges) {
      if (change.successorId !== task.id) return review("DEPENDENCY_CHANGED");
      const checked = await validateDependencyProposalTx(tx, actor, change, workloadDay(due.proposedFrom), "EDIT");
      if (!checked.ok) return review("DEPENDENCY_CHANGED");
      proposedEdges.push(change);
    }
  }
  const constraints = await tx.milestoneTaskConstraint.findMany({
    where: { taskId: task.id }, include: { milestone: true }, take: MAX_TIMELINE_EDGES + 1,
  });
  const plan = { taskId: task.id, plannedStartOn: due.plannedStartOn && workloadDay(due.plannedStartOn),
    plannedEndOn: due.plannedEndOn && workloadDay(due.plannedEndOn) };
  if (constraints.length > MAX_TIMELINE_EDGES || constraints.some((row) => evaluateMilestoneConstraints(plan,
    { ...row.milestone, onDate: workloadDay(row.milestone.onDate) }, [row]).length)) return review("MILESTONE_CHANGED");

  const through = [task.plannedEndOn, due.plannedEndOn].reduce<Date>((day, end) => end && end > day ? end : day, date);
  if (await hasWorkloadPeriodLock(tx, due.proposedFrom, through)) return review("PERIOD_LOCKED");
  const previous = await tx.taskPlanRevision.findFirst({ where: { taskId: task.id, status: "APPLIED", validTo: null } });
  if (!previous?.validFrom || previous.validFrom > due.proposedFrom) return review("BASELINE_MISSING");
  const participants = getParticipants(due.participantsSnapshot);
  if (!participants) return review("PARTICIPANT_CHANGED");
  const ids = participants.map((row) => row.userId);
  if (ids.length) {
    await tx.$queryRaw(Prisma.sql`SELECT id FROM "User" WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR SHARE`);
    if (await tx.user.count({ where: { id: { in: ids }, isActive: true, deletedAt: null } }) !== ids.length) {
      return review("PARTICIPANT_CHANGED");
    }
    for (const id of ids) if (!await isValidAssignee(tx, owner, id) && id !== task.assigneeId) return review("PARTICIPANT_CHANGED");
  }

  const previousDay = workloadDate(addDays(workloadDay(due.proposedFrom), -1));
  const priorWhere = { id: previous.id, version: previous.version, status: "APPLIED" as const };
  await tx.taskPlanRevision.update({ where: priorWhere, data: previousDay < previous.validFrom
    ? { status: "CANCELLED", validFrom: null, validTo: null, activatedOn: null, version: { increment: 1 } }
    : { validTo: previousDay, version: { increment: 1 } } });
  await applyParticipants(tx, due, participants);
  for (const change of proposedEdges) {
    const { edgeId, expectedEdgeVersion, predecessorId, successorId, type, lagWorkingDays, calendarVersionId } = change;
    if (edgeId && expectedEdgeVersion) {
      const where = { id: edgeId, version: expectedEdgeVersion };
      if (change.operation === "DELETE_DEPENDENCY") await tx.taskDependency.delete({ where });
      else await tx.taskDependency.update({ where, data: { type, lagWorkingDays, calendarVersionId, version: { increment: 1 } } });
    } else {
      await tx.taskDependency.create({ data: { predecessorId, successorId, type, lagWorkingDays, calendarVersionId } });
    }
  }
  const changesDates = task.plannedStartOn?.getTime() !== due.plannedStartOn?.getTime() ||
    task.plannedEndOn?.getTime() !== due.plannedEndOn?.getTime();
  const parentDateEdit = changesDates && !task.parentTaskId && await tx.task.count({ where: { parentTaskId: task.id } }) > 0;
  const saved = await tx.task.update({ where: { id: task.id, planningVersion: task.planningVersion }, data: {
    plannedStartOn: due.plannedStartOn, plannedEndOn: due.plannedEndOn, workTypeCode: due.workTypeCode,
    ...party, planningVersion: { increment: 1 },
    ...(parentDateEdit ? { parentDatesMode: "MANUAL" } : {}),
  } });
  await tx.taskPlanRevision.update({ where: { id: due.id, version: due.version, status: "APPROVED_FUTURE" }, data: {
    status: "APPLIED", validFrom: due.proposedFrom, activatedOn: due.proposedFrom, activationKey: key, version: { increment: 1 },
  } });
  await updateStepShellTx(tx, actor, task, saved, workloadDay(due.proposedFrom));
  await audit("REVISION_ACTIVATED", { status: "APPLIED", asOf: workloadDay(date), validFrom: workloadDay(due.proposedFrom),
    previousRevisionId: previous.id, planningVersion: saved.planningVersion,
    executionParty: party.executionParty, previousExecutionParty: task.executionParty, dependencyChangeCount: proposedEdges.length });
  return { status: "APPLIED", revisionId: due.id, planningVersion: saved.planningVersion } as const;
}

async function applyParticipants(tx: Tx, revision: TaskPlanRevision, participants: readonly Participant[]) {
  const taskId = revision.taskId;
  const existing = await tx.taskParticipation.findMany({ where: { taskId }, include: {
    intensityIntervals: { orderBy: { startsOn: "asc" } },
  } });
  const remaining = new Set(participants.map((row) => row.userId));
  const removed = existing.filter((row) => !remaining.has(row.userId)).map((row) => row.id);
  if (removed.length) {
    await tx.taskWorkIntensityInterval.deleteMany({ where: { taskParticipationId: { in: removed } } });
    await tx.taskParticipation.deleteMany({ where: { id: { in: removed }, taskId } });
  }
  for (const participant of participants) {
    const old = existing.find((row) => row.userId === participant.userId);
    const data = {
      role: participant.role, intensity: participant.intensity, templateOverrideId: participant.templateOverrideId,
      overrideReason: participant.overrideReason, participationId: participant.participationId ?? old?.participationId ?? null,
    };
    const intervals = old?.intensityIntervals.map((row) => ({
      startsOn: workloadDay(row.startsOn), endsOn: workloadDay(row.endsOn), intensity: row.intensity,
      overrideRate: row.overrideRate?.toNumber() ?? null, reason: row.reason,
    })) ?? [];
    const intervalsChanged = !isDeepStrictEqual(intervals, [...participant.intervals].sort((a, b) => a.startsOn.localeCompare(b.startsOn)));
    if (old && !intervalsChanged &&
      old.role === data.role && old.intensity === data.intensity && old.templateOverrideId === data.templateOverrideId &&
      old.overrideReason === data.overrideReason && old.participationId === data.participationId) continue;
    const current = old ? await tx.taskParticipation.update({
      where: { id: old.id, version: old.version },
      data: { ...data, version: { increment: 1 } },
    }) : await tx.taskParticipation.create({ data: { ...data, taskId, liveTaskId: taskId, userId: participant.userId } });
    if (!intervalsChanged) continue;
    await tx.taskWorkIntensityInterval.deleteMany({ where: { taskParticipationId: current.id } });
    if (participant.intervals.length) await tx.taskWorkIntensityInterval.createMany({ data: participant.intervals.map((row) => ({
      taskParticipationId: current.id, startsOn: workloadDate(row.startsOn), endsOn: workloadDate(row.endsOn),
      intensity: row.intensity, overrideRate: row.overrideRate, reason: row.reason,
    })) });
  }
}
