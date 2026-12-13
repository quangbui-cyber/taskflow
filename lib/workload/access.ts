import type { Prisma } from "@prisma/client";
import { workloadEnabled, workloadPlanningEnabled } from "../features";
import { assertTaskAccess } from "../taskAccess";
import { ownerOrNull, type OwnerColumns } from "../workOwner";
import { workloadCan, type WorkloadActor } from "./policy";
import { requireWorkloadPlanningReady } from "./revisionBootstrap";
import { todayVN } from "./timelineDates";

type Db = Prisma.TransactionClient;
type SessionUser = { id: string } | null | undefined;

const forbidden = { ok: false, code: "FORBIDDEN", message: "Bạn không có quyền thực hiện thao tác này" } as const;

export async function loadWorkloadActorFrom(db: Db, sessionUser: SessionUser): Promise<WorkloadActor | null> {
  if (!workloadEnabled() || !sessionUser?.id) return null;
  const row = await db.user.findFirst({
    where: { id: sessionUser.id, isActive: true, deletedAt: null },
    select: {
      id: true, role: true, isActive: true, deletedAt: true,
      workloadTeamGrants: { select: { teamId: true } },
      workloadProgramGrants: { select: { programId: true } },
    },
  });
  if (!row) return null;
  return {
    id: row.id, role: row.role, isActive: row.isActive, deletedAt: row.deletedAt,
    managedTeamIds: row.workloadTeamGrants.map(({ teamId }) => teamId),
    coordinatedProgramIds: row.workloadProgramGrants.map(({ programId }) => programId),
  };
}

export async function requireWorkloadPlanningActor(db: Db, sessionUser: SessionUser) {
  if (!workloadPlanningEnabled()) return forbidden;
  const actor = await loadWorkloadActorFrom(db, sessionUser);
  if (!actor) return forbidden;
  const ready = await requireWorkloadPlanningReady(db);
  return ready.ok ? { ok: true as const, actor } : ready;
}

/** The program comes from the Task's current native owner, never the request. */
export async function loadWorkloadProgramForTask(db: Db, task: OwnerColumns) {
  const owner = ownerOrNull(task);
  if (!owner || owner.kind === "CLIENT") return null;
  const day = new Date(todayVN() + "T00:00:00Z");
  const bindings = await db.sourceBinding.findMany({
    where: {
      kind: owner.kind, sourceId: owner.id, effectiveFrom: { lte: day },
      OR: [{ effectiveTo: null }, { effectiveTo: { gte: day } }],
    },
    select: { program: { select: { id: true, teamId: true, version: true } } },
    take: 2,
  });
  return bindings.length === 1 ? bindings[0].program : null;
}

type TaskPlanAccessRequest =
  | { action: "SUBMIT_TASK_PLAN"; taskId: string }
  | { action: "CANCEL_OWN_TASK_PLAN" | "APPROVE_TASK_PLAN"; proposalId: string }
  | { action: "APPLY_DRAFT_CHANGE"; changeId: string };

async function loadTaskPlanContext(db: Db, input: TaskPlanAccessRequest) {
  if (input.action === "SUBMIT_TASK_PLAN") {
    return { taskId: input.taskId, requestAuthorUserId: null, hasProposal: false };
  }
  if (input.action !== "APPLY_DRAFT_CHANGE") {
    const proposal = await db.taskPlanProposal.findUnique({
      where: { id: input.proposalId }, select: { taskId: true, authorId: true, status: true },
    });
    return proposal?.status === "PENDING"
      ? { taskId: proposal.taskId, requestAuthorUserId: proposal.authorId, hasProposal: true }
      : null;
  }
  const change = await db.draftChange.findUnique({
    where: { id: input.changeId },
    select: {
      taskId: true, originAuthorId: true, originProposalId: true, status: true,
      originProposal: { select: { taskId: true, authorId: true, status: true } },
    },
  });
  if (change?.status !== "PENDING") return null;
  if (change.originProposalId && (change.originProposal?.taskId !== change.taskId ||
    change.originProposal.authorId !== change.originAuthorId || change.originProposal.status !== "PENDING")) return null;
  return {
    taskId: change.taskId, requestAuthorUserId: change.originProposal?.authorId ?? null,
    hasProposal: change.originProposalId !== null,
  };
}

export async function authorizeWorkloadTaskPlan(db: Db, sessionUser: SessionUser, input: TaskPlanAccessRequest) {
  const access = await requireWorkloadPlanningActor(db, sessionUser);
  if (!access.ok) return access;
  const { actor } = access;
  const context = await loadTaskPlanContext(db, input);
  if (!context) return forbidden;

  const changesSource = input.action === "APPROVE_TASK_PLAN" || input.action === "APPLY_DRAFT_CHANGE";
  const native = await assertTaskAccess(db, actor, context.taskId, changesSource ? "EDIT" : "VIEW");
  if (!("task" in native)) return forbidden;
  const task = native.task;
  const program = await loadWorkloadProgramForTask(db, task);
  if (!program) return forbidden;
  const explicitParticipant = input.action === "SUBMIT_TASK_PLAN" && task.assigneeId !== actor.id
    ? await db.taskParticipation.findUnique({
      where: { taskId_userId: { taskId: task.id, userId: actor.id } }, select: { userId: true },
    })
    : null;
  const allowed = workloadCan(true, actor, input.action, {
    programId: program.id, teamId: program.teamId, assigneeUserId: task.assigneeId,
    participantUserIds: explicitParticipant ? [explicitParticipant.userId] : [],
    requestAuthorUserId: context.requestAuthorUserId, requestStatus: "PENDING", hasProposal: context.hasProposal,
  });
  return allowed ? { ok: true as const, actor, task, program } : forbidden;
}
