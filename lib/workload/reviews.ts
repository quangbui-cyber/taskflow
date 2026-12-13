import { type Prisma } from "@prisma/client";
import { assertOwnerAccess, assertTaskAccess } from "../taskAccess";
import { requireWorkloadPlanningActor } from "./access";
import { workloadCan, type WorkloadActor } from "./policy";
import { inWorkloadTransaction, type WorkloadWriteDb } from "./programMutation";
import { lockWorkloadSettingsTx } from "./settings";
import { workloadScopeTaskState } from "./scopes";
import { todayVN } from "./timelineDates";
import { workloadDate, workloadFailure, workloadId, workloadVersion } from "./validation";

export async function canAccessWorkloadProgramSource(
  tx: Prisma.TransactionClient, actor: WorkloadActor, programId: string, write = false,
) {
  const day = workloadDate(todayVN());
  const sources = await tx.sourceBinding.findMany({
    where: { programId, effectiveFrom: { lte: day }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: day } }] },
    select: { kind: true, sourceId: true },
  });
  for (const source of sources) {
    if (source.kind === "EXPECTED_EVENT") continue;
    if ("ok" in await assertOwnerAccess(tx, actor, { kind: source.kind, id: source.sourceId }, write ? "CREATE_TASK" : "VIEW")) return true;
  }
  return false;
}

export function appendSupportReview(db: WorkloadWriteDb, session: { id: string }, input: {
  decisionId: string; expectedVersion: number; kind: "NOTE" | "UNCHANGED" | "CLOSE";
  note?: string | null; idempotencyKey: string;
}) {
  const note = typeof input.note === "string" ? input.note.trim() || null : null;
  if (!workloadId(input.decisionId) || !workloadId(input.idempotencyKey) || !workloadVersion(input.expectedVersion) ||
    !["NOTE", "UNCHANGED", "CLOSE"].includes(input.kind) || (input.kind === "NOTE" && !note) ||
    (input.note != null && typeof input.note !== "string") || (note && note.length > 5000)) {
    return Promise.resolve(workloadFailure.INVALID);
  }
  return inWorkloadTransaction(db, async (tx) => {
    await lockWorkloadSettingsTx(tx);
    const ready = await requireWorkloadPlanningActor(tx, session);
    if (!ready.ok) return ready;
    await tx.$queryRaw`SELECT id FROM "SupportDecision" WHERE id = ${input.decisionId} FOR UPDATE`;
    const decision = await tx.supportDecision.findUnique({
      where: { id: input.decisionId }, include: { program: { select: { teamId: true } } },
    });
    if (!decision || !workloadCan(true, ready.actor, "REVIEW_SUPPORT", {
      programId: decision.programId, teamId: decision.program.teamId, assigneeUserId: null,
    }) || !await canAccessWorkloadProgramSource(tx, ready.actor, decision.programId)) return workloadFailure.FORBIDDEN;

    const prior = await tx.supportReview.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
    if (prior) return prior.decisionId === decision.id && prior.actorId === ready.actor.id && prior.kind === input.kind &&
      prior.note === note ? { ok: true as const, value: prior } : workloadFailure.STALE;
    if (decision.version !== input.expectedVersion || decision.followUp !== "OPEN") return workloadFailure.STALE;
    await tx.supportDecision.update({
      where: { id: decision.id, version: decision.version }, data: {
        version: { increment: 1 }, ...(input.kind === "CLOSE" ? { followUp: "CLOSED" as const } : {}),
      },
    });
    const row = await tx.supportReview.create({ data: {
      decisionId: decision.id, kind: input.kind, actorId: ready.actor.id, note, idempotencyKey: input.idempotencyKey,
      evidenceRef: JSON.stringify(decision.afterRevisionIds),
    } });
    return { ok: true as const, value: row };
  });
}

export function recordSupportSignal(db: WorkloadWriteDb, session: { id: string }, input: { programId: string; reason: string }) {
  if (!workloadId(input.programId) || typeof input.reason !== "string" || !input.reason.trim() || input.reason.length > 5000) {
    return Promise.resolve(workloadFailure.INVALID);
  }
  return inWorkloadTransaction(db, async (tx) => {
    const access = await requireWorkloadPlanningActor(tx, session);
    if (!access.ok) return access;
    if (!await canAccessWorkloadProgramSource(tx, access.actor, input.programId)) return workloadFailure.FORBIDDEN;
    const signal = await tx.supportSignal.create({
      data: { programId: input.programId, authorId: access.actor.id, reason: input.reason.trim() },
    });
    return { ok: true as const, value: signal };
  });
}

export async function getCompletionSuggestions(
  db: Prisma.TransactionClient, session: { id: string }, input: { programId: string; on: string },
) {
  if (!workloadId(input.programId)) return workloadFailure.INVALID;
  const on = workloadDate(input.on);
  if (!Number.isFinite(on.getTime()) || on.toISOString().slice(0, 10) !== input.on) return workloadFailure.INVALID;
  const access = await requireWorkloadPlanningActor(db, session);
  if (!access.ok) return access;
  if (!await canAccessWorkloadProgramSource(db, access.actor, input.programId)) return workloadFailure.FORBIDDEN;
  const scopes = await db.workloadScope.findMany({
    where: { programId: input.programId },
    select: {
      id: true, title: true,
      tasks: { select: { taskId: true, task: { select: {
        status: true, assigneeId: true, workloadParticipants: { select: { userId: true } },
      } } } },
      responsibilities: {
        where: { startsOn: { lte: on }, endsOn: { gte: on } },
        select: { kind: true, participationId: true, participation: { select: { userId: true } } },
      },
    }, orderBy: { id: "asc" },
  });
  const value = [];
  for (const scope of scopes) {
    if (workloadScopeTaskState(scope.tasks.map(({ task }) => ({ status: task?.status ?? null }))) !== "DONE") continue;
    const execute = scope.responsibilities.filter(({ kind }) => kind === "EXECUTE");
    const executors = new Set(execute.map(({ participation }) => participation.userId));
    if (!executors.size || executors.has(null)) continue;
    const covered = new Set<string>();
    const coversEveryTask = scope.tasks.every(({ task }) => {
      if (!task) return false;
      const users = [task.assigneeId, ...task.workloadParticipants.map(({ userId }) => userId)];
      const assigned = users.filter((id): id is string => id !== null && executors.has(id));
      for (const id of assigned) covered.add(id);
      return assigned.length > 0;
    });
    if (!coversEveryTask || covered.size < executors.size) continue;
    const allowed = await Promise.all(scope.tasks.map(({ taskId }) =>
      taskId ? assertTaskAccess(db, access.actor, taskId, "VIEW").then((result) => "task" in result) : false));
    if (allowed.includes(false)) continue;
    value.push({
      id: scope.id, title: scope.title, execute: execute.map(({ kind, participationId }) => ({ kind, participationId })),
      retained: scope.responsibilities.filter(({ kind }) => kind !== "EXECUTE")
        .map(({ kind, participationId }) => ({ kind, participationId })),
    });
  }
  return { ok: true as const, value };
}
