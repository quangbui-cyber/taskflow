import type { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import { planHandovers } from "./handovers";
import { saveParticipationSegments, type SaveParticipationInput } from "./participations";
import { mutateWorkloadProgram, type ProgramMutation, type WorkloadMutationFailure, type WorkloadWriteDb } from "./programMutation";
import { saveScope } from "./scopes";
import { isISODate, todayVN } from "./timelineDates";
import type { WorkloadInterval, WorkloadParticipationSegment, WorkloadResponsibilityKind } from "./types";
import { workloadDate, workloadDay, workloadFailure, workloadId } from "./validation";

type AllocationChange = Omit<Extract<SaveParticipationInput, { participationId: null }>, keyof ProgramMutation | "effectiveOn"> |
  Omit<Extract<SaveParticipationInput, { participationId: string }>, keyof ProgramMutation | "effectiveOn">;
type RetainedAllocation = Extract<AllocationChange, { participationId: string }>;
type ScopeResponsibilityChange = WorkloadInterval & {
  allocation: "RETAINED" | "SUPPORT"; kind: WorkloadResponsibilityKind; description?: string | null;
};
type ScopeChange = { scopeId: string | null; expectedVersion: number; title: string; responsibilities: readonly ScopeResponsibilityChange[] };
export type SupportDecisionInput = ProgramMutation & {
  effectiveOn: string;
  reason: string;
  retained: RetainedAllocation;
  support: AllocationChange;
  scopes: readonly ScopeChange[];
  handovers: Parameters<typeof planHandovers>[2]["tasks"];
};

class AbortSupportDecision extends Error {
  constructor(readonly result: WorkloadMutationFailure) {
    super(result.message);
  }
}

const fromDay = (segments: readonly WorkloadParticipationSegment[], on: string) =>
  segments.some((segment) => segment?.startsOn <= on && segment?.endsOn >= on);

type CaptureBalance = (tx: Prisma.TransactionClient, users: string[]) => Promise<Prisma.InputJsonObject>;

export async function planSupportDecision(db: WorkloadWriteDb, session: { id: string }, input: SupportDecisionInput, capture?: CaptureBalance) {
  const { retained, support, scopes, effectiveOn, handovers } = input;
  if (!isISODate(effectiveOn) || effectiveOn < todayVN() || typeof input.reason !== "string" ||
    !input.reason.trim() || input.reason.length > 2_000 || !workloadId(retained?.participationId) || !support ||
    retained.participationId === support.participationId || !Array.isArray(retained.segments) || !Array.isArray(support.segments) ||
    !fromDay(retained.segments, effectiveOn) || !fromDay(support.segments, effectiveOn) ||
    !Array.isArray(scopes) || scopes.length === 0 || scopes.length > 20 || !Array.isArray(handovers) || handovers.length > 100 ||
    !scopes.every((scope) => scope && Array.isArray(scope.responsibilities) && scope.responsibilities.length > 0 &&
      scope.responsibilities.every((item: ScopeResponsibilityChange) => item &&
        (item.allocation === "RETAINED" || item.allocation === "SUPPORT")))) return workloadFailure.INVALID;
  const scopeIds = scopes.flatMap((scope) => scope.scopeId ? [scope.scopeId] : []);
  const allocations = scopes.flatMap((scope) => scope.responsibilities.map((row: ScopeResponsibilityChange) => row.allocation));
  if (new Set(scopeIds).size !== scopeIds.length || !allocations.includes("RETAINED") || !allocations.includes("SUPPORT")) {
    return workloadFailure.INVALID;
  }

  try {
    return await mutateWorkloadProgram(db, session, input, "ASSIGN", "SUPPORT_DECISION_PLANNED", async (tx, _, programVersion) => {
      const startsOn = workloadDate(effectiveOn);
      const existing = await tx.workloadParticipation.findMany({
        where: { programId: input.programId, id: { in: [retained.participationId, ...(support.participationId ? [support.participationId] : [])] } },
        include: { segments: { where: { endsOn: { gte: startsOn } }, orderBy: { startsOn: "asc" }, select: { id: true } } },
      });
      const lead = existing.find((row) => row.id === retained.participationId);
      const helper = existing.find((row) => row.id === support.participationId);
      if (!lead || (support.participationId && !helper)) return workloadFailure.STALE;
      const helperPhase = support.participationId === null ? support.phase : helper?.phase;
      const helperUserId = support.participationId === null
        ? support.assignee?.kind === "PERSON" ? support.assignee.userId : null
        : helper?.userId;
      if (helperPhase !== lead.phase || (helperUserId && helperUserId === lead.userId) ||
        (support.participationId === null && support.assignee?.kind === "PLACEHOLDER" && support.assignee.slotId === lead.slotId) ||
        (handovers.length && !helperUserId)) return workloadFailure.INVALID;

      if (handovers.length) {
        if (handovers.some((task) => !task || !workloadId(task.id))) return workloadFailure.INVALID;
        const links = await tx.scopeTask.findMany({
          where: { scope: { programId: input.programId }, scopeId: { in: scopeIds }, taskId: { in: handovers.map((task) => task.id) } },
          select: { taskId: true },
        });
        const linked = new Set(links.map((link) => link.taskId));
        if (!handovers.every((task) => linked.has(task.id))) return workloadFailure.INVALID;
      }

      const affected = [...new Set([lead.userId, helperUserId].flatMap((id) => id ? [id] : []))];
      const workloadBefore = await capture?.(tx, affected);
      let nextVersion = programVersion;
      const child = (name: string) => ({
        programId: input.programId, expectedProgramVersion: nextVersion,
        requestKey: createHash("sha256").update(JSON.stringify([input.requestKey, name])).digest("hex"),
      });
      const keep = await saveParticipationSegments(tx, session, { ...retained, ...child("retained"), effectiveOn });
      if (!keep.ok) throw new AbortSupportDecision(keep);
      nextVersion = keep.value.programVersion;
      const give = await saveParticipationSegments(tx, session, { ...support, ...child("support"), effectiveOn });
      if (!give.ok) throw new AbortSupportDecision(give);
      nextVersion = give.value.programVersion;
      const updatedScopes: string[] = [];
      for (const [index, scope] of scopes.entries()) {
        const otherResponsibilities = scope.scopeId ? await tx.scopeResponsibility.findMany({
          where: {
            scopeId: scope.scopeId, scope: { programId: input.programId }, endsOn: { gte: startsOn },
            participationId: { notIn: [keep.value.id, give.value.id] },
          },
        }) : [];
        const responsibilities = [
          ...scope.responsibilities.map((item: ScopeResponsibilityChange) => ({
            participationId: item.allocation === "RETAINED" ? keep.value.id : give.value.id,
            kind: item.kind, startsOn: item.startsOn, endsOn: item.endsOn, description: item.description,
          })),
          ...otherResponsibilities.map((item) => ({
            participationId: item.participationId, kind: item.kind, description: item.description,
            startsOn: item.startsOn < startsOn ? effectiveOn : workloadDay(item.startsOn), endsOn: workloadDay(item.endsOn),
          })),
        ];
        const saved = await saveScope(tx, session, { scopeId: scope.scopeId, expectedVersion: scope.expectedVersion,
          title: scope.title, effectiveOn, ...child("scope-" + index), responsibilities });
        if (!saved.ok) throw new AbortSupportDecision(saved);
        nextVersion = saved.value.programVersion;
        updatedScopes.push(saved.value.id);
      }
      let queued: Awaited<ReturnType<typeof planHandovers>> | undefined;
      if (helperUserId && handovers.length) {
        queued = await planHandovers(tx, session, { ...child("handovers"), effectiveOn, toUserId: helperUserId, tasks: handovers });
        if (!queued.ok) throw new AbortSupportDecision(queued);
        nextVersion = queued.value.programVersion;
      }
      const beforeRevisionIds = existing.flatMap((row) => row.segments.map((segment) => segment.id)).sort();
      const afterRevisionIds = [...keep.value.segmentIds, ...give.value.segmentIds].sort();
      const decision = await tx.supportDecision.create({ data: { programId: input.programId, beforeRevisionIds, afterRevisionIds, effectiveOn: startsOn } });
      const receipt = { id: decision.id, version: decision.version, retainedId: keep.value.id, supportId: give.value.id,
        scopeIds: updatedScopes, handovers: queued?.ok ? queued.value.outcomes : [] };
      const workloadAfter = await capture?.(tx, affected);
      return { ok: true, value: { before: { revisionIds: beforeRevisionIds }, after: {
        ...receipt, revisionIds: afterRevisionIds, effectiveOn, reason: input.reason.trim(),
        ...(workloadBefore && workloadAfter ? { comparison: { before: workloadBefore, after: workloadAfter } } : {}),
      }, receipt, versionAfterWrites: nextVersion } };
    });
  } catch (error) {
    if (error instanceof AbortSupportDecision) return error.result;
    throw error;
  }
}
