import type { Prisma, PrismaClient } from "@prisma/client";
import { assertTaskAccess } from "../taskAccess";
import { requireWorkloadPlanningActor } from "./access";
import { workloadCan } from "./policy";
import { canAccessWorkloadProgramSource, getCompletionSuggestions } from "./reviews";
import { todayVN } from "./timelineDates";
import { orderedSegments, workloadDay, workloadFailure, workloadId } from "./validation";
import type { WorkloadParticipationSegment } from "./types";

function object(value: Prisma.JsonValue | undefined): Prisma.JsonObject | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value : undefined;
}

async function access(tx: Prisma.TransactionClient, session: { id: string }, programId: string) {
  const ready = await requireWorkloadPlanningActor(tx, session);
  if (!ready.ok) return ready;
  const program = await tx.workloadProgram.findUnique({ where: { id: programId }, select: { teamId: true } });
  if (!program || !await canAccessWorkloadProgramSource(tx, ready.actor, programId)) return workloadFailure.FORBIDDEN;
  return { ok: true as const, actor: ready.actor, resource: { programId, teamId: program.teamId, assigneeUserId: null } };
}

export async function queryWeeklyReview(db: PrismaClient, session: { id: string }, programId: string, now: Date) {
  if (!workloadId(programId) || !Number.isFinite(now.getTime())) return workloadFailure.INVALID;
  return db.$transaction(async (tx) => {
    const grant = await access(tx, session, programId);
    if (!grant.ok) return grant;
    const [decisions, recent, audits, signals, suggestions] = await Promise.all([
      tx.supportDecision.findMany({ where: { programId, followUp: "OPEN" }, include: { reviews: { orderBy: [{ reviewedAt: "asc" }, { id: "asc" }] } },
        orderBy: [{ effectiveOn: "desc" }, { id: "asc" }] }),
      tx.supportDecision.findMany({ where: { programId, followUp: "CLOSED" }, include: { reviews: { orderBy: [{ reviewedAt: "asc" }, { id: "asc" }] } },
        orderBy: [{ effectiveOn: "desc" }, { id: "asc" }], take: 12 }),
      tx.workloadAudit.findMany({ where: { entityId: programId, kind: "SUPPORT_DECISION_PLANNED" }, select: { after: true } }),
      tx.supportSignal.findMany({ where: { programId }, orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: 20 }),
      getCompletionSuggestions(tx, session, { programId, on: todayVN(now) }),
    ]);
    const stateByDecision = new Map(audits.flatMap(({ after }) => {
      const event = object(after);
      const receipt = object(event?.receipt);
      const state = object(event?.state);
      return typeof receipt?.id === "string" && state ? [[receipt.id, state] as const] : [];
    }));
    const states = [...decisions, ...recent].map((decision) => stateByDecision.get(decision.id));
    const intentIds = states.flatMap((state) => Array.isArray(state?.handovers)
      ? state.handovers.flatMap((outcome) => {
        const id = object(outcome)?.intentId;
        return typeof id === "string" ? [id] : [];
      }) : []);
    const intents = await tx.handoverIntent.findMany({ where: { id: { in: intentIds } },
      select: { id: true, liveTaskId: true, status: true, fromUserId: true, toUserId: true, effectiveOn: true },
    });
    const names = await tx.user.findMany({ where: { id: { in: [...new Set([
      ...intents.flatMap(({ fromUserId, toUserId }) => fromUserId ? [fromUserId, toUserId] : [toUserId]),
      ...signals.map(({ authorId }) => authorId),
      ...[...decisions, ...recent].flatMap(({ reviews }) => reviews.map(({ actorId }) => actorId)),
    ])] } }, select: { id: true, name: true } });
    const nameById = new Map(names.map((row) => [row.id, row.name]));
    const allowedIntents = new Map();
    for (const intent of intents) {
      if (!intent.liveTaskId) continue;
      const native = await assertTaskAccess(tx, grant.actor, intent.liveTaskId, "VIEW");
      if (!("task" in native)) continue;
      allowedIntents.set(intent.id, {
        id: intent.id, title: native.task.title, status: intent.status, on: workloadDay(intent.effectiveOn),
        from: intent.fromUserId ? nameById.get(intent.fromUserId) ?? null : null,
        to: nameById.get(intent.toUserId) ?? "Nhân sự",
      });
    }
    const rows = [...decisions, ...recent].map((row, i) => {
      const state = states[i];
      const handovers = Array.isArray(state?.handovers) ? state.handovers.flatMap((item) => {
        const data = object(item);
        if (typeof data?.intentId === "string") {
          const intent = allowedIntents.get(data.intentId);
          return intent ? [intent as { id: string; title: string; status: string; on: string; from: string | null; to: string }] : [];
        }
        return data?.status === "NOT_SCHEDULABLE" ? [{
          id: String(data.taskId), status: "NOT_SCHEDULABLE", title: "Việc chưa lên lịch được", on: "", from: null, to: "",
        }] : [];
      }) : [];
      return {
        id: row.id, version: row.version, effectiveOn: workloadDay(row.effectiveOn), open: row.followUp === "OPEN",
        reason: typeof state?.reason === "string" ? state.reason : null,
        comparison: object(state?.comparison) ?? null,
        handovers,
        history: row.reviews.map(({ id, kind, actorId, reviewedAt, note }) => ({
          id, kind, by: nameById.get(actorId) ?? "Nhân sự", at: reviewedAt.toISOString(), note,
        })),
      };
    });
    return { ok: true as const, value: {
      rows, canReview: workloadCan(true, grant.actor, "REVIEW_SUPPORT", grant.resource),
      signals: signals.map(({ id, authorId, reason, createdAt }) => ({ id, by: nameById.get(authorId) ?? "Nhân sự", reason, at: createdAt.toISOString() })),
      suggestions: suggestions.ok ? suggestions.value : [],
    } };
  }, { isolationLevel: "RepeatableRead" });
}

export async function queryBalanceChangeRequests(db: PrismaClient, session: { id: string }, programId: string) {
  if (!workloadId(programId)) return workloadFailure.INVALID;
  return db.$transaction(async (tx) => {
    const grant = await access(tx, session, programId);
    if (!grant.ok) return grant;
    const canManage = workloadCan(true, grant.actor, "ASSIGN", grant.resource);
    const rows = await tx.assignmentRequest.findMany({
      where: { participation: { programId }, ...(canManage ? {} : { authorId: session.id }) },
      include: { author: { select: { name: true } }, participation: { select: { requiredLevel: true, phase: true } } },
      orderBy: [{ effectiveOn: "desc" }, { id: "asc" }], take: 100,
    });
    const currentSourceWrite = canManage && await canAccessWorkloadProgramSource(tx, grant.actor, programId, true);
    return { ok: true as const, value: rows.map(({ id, version, status, authorId, author, participation, effectiveOn, payload }) => {
      const on = workloadDay(effectiveOn);
      const data = object(payload);
      const proposed: WorkloadParticipationSegment[] | null = Array.isArray(data?.segments) ? orderedSegments(data.segments as WorkloadParticipationSegment[], on) : null;
      const resource = { ...grant.resource, requestAuthorUserId: authorId, requestStatus: status === "CONFLICT" ? undefined : status };
      return {
        id, version, status, by: author.name, on, phase: participation.phase, level: participation.requiredLevel,
        reason: typeof data?.reason === "string" ? data.reason : null, proposed: proposed ?? [],
        canCancel: workloadCan(true, grant.actor, "CANCEL_OWN_REQUEST", resource),
        canReject: workloadCan(true, grant.actor, "RESOLVE_REQUEST", resource),
        canApprove: currentSourceWrite && workloadCan(true, grant.actor, "RESOLVE_REQUEST", resource),
      };
    }) };
  }, { isolationLevel: "RepeatableRead" });
}

export async function queryBalanceHandoverChoices(db: PrismaClient, session: { id: string }, programId: string, scopeId: string) {
  if (!workloadId(programId) || !workloadId(scopeId)) return workloadFailure.INVALID;
  return db.$transaction(async (tx) => {
    const grant = await access(tx, session, programId);
    if (!grant.ok) return grant;
    if (!workloadCan(true, grant.actor, "PLAN_HANDOVER", grant.resource)) return workloadFailure.FORBIDDEN;
    const links = await tx.scopeTask.findMany({ where: { scopeId, scope: { programId }, taskId: { not: null } },
      select: { taskId: true }, orderBy: { id: "asc" }, take: 100 });
    const choices = [];
    for (const { taskId } of links) {
      if (!taskId) continue;
      const allowed = await assertTaskAccess(tx, grant.actor, taskId, "EDIT");
      if (!("task" in allowed)) continue;
      const task = await tx.task.findUnique({
        where: { id: taskId }, select: { id: true, title: true, planningVersion: true, updatedAt: true,
          assignee: { select: { name: true } } },
      });
      if (task) choices.push({ id: task.id, title: task.title, planningVersion: task.planningVersion,
        updatedAt: task.updatedAt.toISOString(), assignee: task.assignee?.name ?? null });
    }
    return { ok: true as const, value: choices };
  }, { isolationLevel: "RepeatableRead" });
}

export type WeeklyReviewData = Extract<Awaited<ReturnType<typeof queryWeeklyReview>>, { ok: true }>["value"];
export type BalanceChangeRequests = Extract<Awaited<ReturnType<typeof queryBalanceChangeRequests>>, { ok: true }>["value"];
export type HandoverChoices = Extract<Awaited<ReturnType<typeof queryBalanceHandoverChoices>>, { ok: true }>["value"];
