import { assertTaskAccess, ownerParticipants } from "../taskAccess";
import { authorizeWorkloadTaskPlan, loadWorkloadProgramForTask, requireWorkloadPlanningActor } from "./access";
import { estimateTaskEffort } from "./coverage";
import { loadCompanyWorkloadInputs } from "./loadData";
import { ensureOfficialPlanningSnapshot } from "./officialReadBoundary";
import { workloadCan } from "./policy";
import { resolveAppliedPlanAt } from "./revisionResolver";
import type { WorkloadWriteDb } from "./programMutation";
import { diffDays, todayVN } from "./timelineDates";
import { workloadDate, workloadDay, workloadFailure, workloadId } from "./validation";

export async function readTaskPlanning(db: WorkloadWriteDb, session: { id: string }, taskId: string, asOf = new Date()) {
  if (!workloadId(taskId)) return workloadFailure.INVALID;
  const access = await requireWorkloadPlanningActor(db, session);
  if (!access.ok) return access;
  const native = await assertTaskAccess(db, access.actor, taskId, "VIEW");
  if (!("task" in native)) return workloadFailure.FORBIDDEN;
  const program = await loadWorkloadProgramForTask(db, native.task);
  if (!program) return workloadFailure.FORBIDDEN;
  const { actor } = access;
  await ensureOfficialPlanningSnapshot(db, { taskIds: [taskId], asOf });
  const fresh = await assertTaskAccess(db, actor, taskId, "VIEW");
  if (!("task" in fresh)) return workloadFailure.FORBIDDEN;
  const { task } = fresh;
  const on = todayVN(asOf);
  const [official, participantRows, maySubmit, ids] = await Promise.all([
    resolveAppliedPlanAt(db, taskId, on),
    db.taskParticipation.findMany({ where: { taskId }, include: { intensityIntervals: { orderBy: { startsOn: "asc" } } },
      orderBy: { userId: "asc" }, take: 101 }),
    authorizeWorkloadTaskPlan(db, session, { action: "SUBMIT_TASK_PLAN", taskId }),
    ownerParticipants(db, task.owner),
  ]);
  const manager = workloadCan(true, actor, "ASSIGN", { programId: program.id, teamId: program.teamId, assigneeUserId: task.assigneeId });
  const canManage = manager && "task" in await assertTaskAccess(db, actor, taskId, "EDIT");
  const [users, proposals, drafts, templates] = await Promise.all([
    db.user.findMany({ where: { id: { in: [...new Set([...ids, ...participantRows.map(({ userId }) => userId),
      ...(task.assigneeId ? [task.assigneeId] : [])])] }, isActive: true, deletedAt: null },
    select: { id: true, name: true }, orderBy: [{ name: "asc" }, { id: "asc" }], take: 201 }),
    db.taskPlanProposal.findMany({ where: { taskId, status: { in: ["PENDING", "APPROVED"] },
      ...(!canManage ? { authorId: actor.id } : {}) },
      select: { id: true, authorId: true, effectiveOn: true, patch: true, status: true,
        revisions: { select: { status: true }, orderBy: { createdAt: "desc" }, take: 1 } },
      orderBy: { effectiveOn: "desc" }, take: 30 }),
    canManage ? db.planningDraft.findMany({ where: { ownerId: actor.id, status: { in: ["DRAFT", "PARTIALLY_APPLIED"] },
      changes: { some: { taskId } } }, select: { id: true, version: true,
      changes: { where: { taskId }, select: { id: true, kind: true, status: true, effectiveOn: true, originProposalId: true } } },
      orderBy: { id: "desc" }, take: 10 }) : [],
    db.effortTemplateVersion.findMany({ where: { startsOn: { lte: workloadDate(on) },
      OR: [{ endsOn: null }, { endsOn: { gte: workloadDate(on) } }] },
      distinct: ["workTypeCode"], select: { workTypeCode: true }, orderBy: { workTypeCode: "asc" }, take: 100 }),
  ]);
  if (participantRows.length > 100 || users.length > 200) return workloadFailure.INVALID;
  const plannedStartOn = official?.plannedStartOn ? workloadDay(official.plannedStartOn) : null;
  const plannedEndOn = official?.plannedEndOn ? workloadDay(official.plannedEndOn) : null;
  let estimate: { hours: number; points: number; complete: boolean } | null = null;
  if (plannedStartOn && plannedEndOn && diffDays(plannedStartOn, plannedEndOn) < 366) {
    const data = await loadCompanyWorkloadInputs(db, session, { from: plannedStartOn, to: plannedEndOn, asOf,
      programIds: [program.id], prepareOfficial: false });
    if (data.ok) estimate = estimateTaskEffort(data, task.id);
  }
  const accounting = canManage && task.assigneeId ? await db.workloadParticipation.findFirst({
    where: { programId: program.id, userId: task.assigneeId, segments: { some: { endsOn: { gte: workloadDate(on) } } } },
    select: { id: true, version: true,
      sourceIntervals: { where: { startsOn: { lte: workloadDate(on) }, endsOn: { gte: workloadDate(on) } }, take: 1, select: { source: true } } },
  }) : null;
  return { ok: true as const, value: {
    taskId, today: on, version: task.planningVersion, canSubmit: maySubmit.ok, canManage,
    plannedStartOn, plannedEndOn, workTypeCode: official?.workTypeCode ?? null, assigneeId: task.assigneeId, estimate,
    executionParty: task.executionParty, externalPartyName: task.externalPartyName, users,
    workTypes: [...new Set([...templates.map(({ workTypeCode }) => workTypeCode), ...(official?.workTypeCode ? [official.workTypeCode] : [])])],
    participants: participantRows.map((row) => ({
      userId: row.userId, role: row.role, intensity: row.intensity, templateOverrideId: row.templateOverrideId,
      overrideReason: row.overrideReason, intervals: row.intensityIntervals.map((interval) => ({
        startsOn: workloadDay(interval.startsOn), endsOn: workloadDay(interval.endsOn), intensity: interval.intensity,
        overrideRate: interval.overrideRate?.toNumber() ?? null, reason: interval.reason,
      })),
    })),
    proposals: proposals.map(({ effectiveOn, revisions, ...row }) => ({
      ...row, effectiveOn: workloadDay(effectiveOn), revisionStatus: revisions[0]?.status ?? null,
      canApprove: canManage && row.status === "PENDING" && row.authorId !== actor.id,
    })),
    drafts: drafts.map((draft) => ({ ...draft, changes: draft.changes.map((row) => ({ ...row, effectiveOn: workloadDay(row.effectiveOn) })) })),
    accounting: accounting ? { participationId: accounting.id, participationVersion: accounting.version,
      programId: program.id, programVersion: program.version, source: accounting.sourceIntervals[0]?.source ?? "TOTAL" as const } : null,
  } };
}

export type TaskPlanningView = Extract<Awaited<ReturnType<typeof readTaskPlanning>>, { ok: true }>["value"];
