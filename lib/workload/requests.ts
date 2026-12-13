import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { requireWorkloadPlanningActor } from "./access";
import { saveParticipationSegments } from "./participations";
import { workloadCan } from "./policy";
import { inWorkloadTransaction, type WorkloadWriteDb } from "./programMutation";
import { canAccessWorkloadProgramSource } from "./reviews";
import { lockWorkloadSettingsTx } from "./settings";
import { orderedSegments, workloadDate, workloadDay, workloadFailure, workloadId, workloadVersion } from "./validation";
import type { WorkloadParticipationSegment } from "./types";

type Session = { id: string };
type RequestInput = { requestId: string; expectedVersion: number; requestKey: string };
type RequestStatus = "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED" | "CONFLICT";
type Receipt = { id: string; status: RequestStatus; version: number };
const getHash = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");

async function receipt(tx: Prisma.TransactionClient, key: string, actorId: string, kind: string, entityId: string, hash: string) {
  const audit = await tx.workloadAudit.findUnique({ where: { idempotencyKey: key } });
  if (!audit) return null;
  const after = audit.after as { hash?: string; result?: Receipt } | null;
  return audit.actorId === actorId && audit.kind === kind && audit.entityId === entityId && after?.hash === hash && after.result
    ? { ok: true as const, value: after.result } : workloadFailure.STALE;
}

function auditRequest(tx: Prisma.TransactionClient, data: {
  actorId: string; entityId: string; kind: string; key: string; hash: string;
  before: Receipt | null; result: Receipt; reason?: string;
}) {
  return tx.workloadAudit.create({ data: {
    actorId: data.actorId, entityType: "WORKLOAD_ASSIGNMENT_REQUEST", entityId: data.entityId,
    kind: data.kind, idempotencyKey: data.key, before: data.before ?? Prisma.JsonNull,
    after: { hash: data.hash, result: data.result, reason: data.reason ?? null },
  } });
}

const fields = { id: true, status: true, version: true } as const;

export function createAssignmentRequest(db: WorkloadWriteDb, session: Session, input: {
  participationId: string; expectedVersion: number; effectiveOn: string;
  segments: readonly WorkloadParticipationSegment[]; requestKey: string; reason?: string;
}) {
  const reason = typeof input.reason === "string" ? input.reason.trim() : undefined;
  const segments = orderedSegments(input.segments, input.effectiveOn);
  if (!segments || !workloadId(input.participationId) || !workloadId(input.requestKey) ||
    !workloadVersion(input.expectedVersion) || (input.reason !== undefined &&
      (typeof input.reason !== "string" || !reason || reason.length > 2_000))) return Promise.resolve(workloadFailure.INVALID);
  return inWorkloadTransaction(db, async (tx) => {
    await lockWorkloadSettingsTx(tx);
    const access = await requireWorkloadPlanningActor(tx, session);
    if (!access.ok) return access;
    const participation = await tx.workloadParticipation.findUnique({
      where: { id: input.participationId }, include: { program: { select: { teamId: true } } },
    });
    if (!participation || !workloadCan(true, access.actor, "REQUEST_CHANGE", {
      programId: participation.programId, teamId: participation.program.teamId, assigneeUserId: participation.userId,
    }) || !await canAccessWorkloadProgramSource(tx, access.actor, participation.programId)) return workloadFailure.FORBIDDEN;
    const kind = "ASSIGNMENT_REQUEST_CREATED";
    const hash = getHash(input);
    const prior = await receipt(tx, input.requestKey, access.actor.id, kind, participation.id, hash);
    if (prior) return prior;
    if (participation.version !== input.expectedVersion) return workloadFailure.STALE;
    const pending = await tx.assignmentRequest.findFirst({ where: { participationId: participation.id, authorId: access.actor.id, status: "PENDING" },
      select: fields, orderBy: { id: "asc" } });
    if (pending) return { ok: true as const, value: pending };
    const result = await tx.assignmentRequest.create({ data: {
      authorId: access.actor.id, participationId: participation.id, effectiveOn: workloadDate(input.effectiveOn),
      baseVersion: participation.version, payload: { segments, ...(reason ? { reason } : {}) },
    }, select: fields });
    await auditRequest(tx, { actorId: access.actor.id, entityId: participation.id, kind, key: input.requestKey, hash, before: null, result });
    return { ok: true as const, value: result };
  });
}

type Resolution = { outcome: "APPROVED" | "REJECTED"; reason?: string };
function finishRequest(db: WorkloadWriteDb, session: Session, input: RequestInput, resolution: Resolution | null) {
  const outcome = resolution?.outcome ?? "CANCELLED";
  const reason = typeof resolution?.reason === "string" ? resolution.reason.trim() : "";
  if (!workloadId(input.requestId) || !workloadId(input.requestKey) || !workloadVersion(input.expectedVersion) ||
    !["APPROVED", "REJECTED", "CANCELLED"].includes(outcome) || (outcome === "REJECTED" && !reason) || reason.length > 5000) {
    return Promise.resolve(workloadFailure.INVALID);
  }
  return inWorkloadTransaction(db, async (tx) => {
    await lockWorkloadSettingsTx(tx);
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${session.id} FOR SHARE`;
    const access = await requireWorkloadPlanningActor(tx, session);
    if (!access.ok) return access;
    await tx.$queryRaw`SELECT id FROM "AssignmentRequest" WHERE id = ${input.requestId} FOR UPDATE`;
    const row = await tx.assignmentRequest.findUnique({
      where: { id: input.requestId },
      include: { participation: { include: { program: { select: { id: true, teamId: true, version: true } } } } },
    });
    if (!row) return workloadFailure.FORBIDDEN;
    const { participation } = row;
    const { program } = participation;
    const action = outcome === "CANCELLED" ? "CANCEL_OWN_REQUEST" : "RESOLVE_REQUEST";
    if (!workloadCan(true, access.actor, action, {
      programId: program.id, teamId: program.teamId, assigneeUserId: participation.userId,
      requestAuthorUserId: row.authorId, requestStatus: "PENDING",
    }) || !await canAccessWorkloadProgramSource(tx, access.actor, program.id, outcome === "APPROVED")) {
      return workloadFailure.FORBIDDEN;
    }
    const kind = "ASSIGNMENT_REQUEST_" + outcome;
    const hash = getHash([input, resolution]);
    const prior = await receipt(tx, input.requestKey, access.actor.id, kind, row.id, hash);
    if (prior) return prior;
    if (row.status !== "PENDING" || row.version !== input.expectedVersion) return workloadFailure.STALE;
    if (outcome === "APPROVED") {
      const effectiveOn = workloadDay(row.effectiveOn);
      const payload = row.payload as { segments?: WorkloadParticipationSegment[] } | null;
      const segments = payload?.segments && orderedSegments(payload.segments, effectiveOn);
      if (!segments) return workloadFailure.INVALID;
      const key = "assignment-request:" + row.id + ":" + row.version;
      if (input.requestKey === key) return workloadFailure.INVALID;
      const applied = await saveParticipationSegments(tx, session, {
        programId: program.id, expectedProgramVersion: program.version, requestKey: key, participationId: participation.id,
        effectiveOn, expectedVersion: row.baseVersion, segments,
      });
      if (!applied.ok) return applied;
    }
    const result = await tx.assignmentRequest.update({
      where: { id: row.id, version: input.expectedVersion, status: "PENDING" },
      data: { status: outcome, version: { increment: 1 } }, select: fields,
    });
    await auditRequest(tx, {
      actorId: access.actor.id, entityId: row.id, kind, key: input.requestKey, hash,
      before: { id: row.id, status: row.status, version: row.version }, result, reason,
    });
    return { ok: true as const, value: result };
  });
}

export function cancelOwnRequest(db: WorkloadWriteDb, session: Session, input: RequestInput) {
  return finishRequest(db, session, input, null);
}

export function resolveAssignmentRequest(db: WorkloadWriteDb, session: Session, input: RequestInput & Resolution) {
  if (input.outcome !== "APPROVED" && input.outcome !== "REJECTED") return Promise.resolve(workloadFailure.INVALID);
  return finishRequest(db, session, input, { outcome: input.outcome, reason: input.reason });
}
