import { hasWorkloadPeriodLock } from "./settings";
import { addDays } from "./timelineDates";
import { WORKLOAD_JOB_LEVELS, WORKLOAD_PHASES, type WorkloadAssignee, type WorkloadJobLevel,
  type WorkloadParticipationSegment, type WorkloadPhase } from "./types";
import { mutateWorkloadProgram, type ProgramMutation, type WorkloadWriteDb } from "./programMutation";
import { orderedSegments, workloadDate, workloadDay, workloadFailure, workloadId, workloadVersion } from "./validation";

type Identity =
  | { participationId: string; expectedVersion: number }
  | { participationId: null; expectedVersion: 0; phase: WorkloadPhase; assignee: WorkloadAssignee; requiredLevel: WorkloadJobLevel };

export type SaveParticipationInput = ProgramMutation & Identity & {
  effectiveOn: string;
  segments: readonly WorkloadParticipationSegment[];
};

export function saveParticipationSegments(db: WorkloadWriteDb, session: { id: string }, input: SaveParticipationInput) {
  const segments = orderedSegments(input.segments, input.effectiveOn);
  if (!segments || (input.participationId !== null && (!workloadId(input.participationId) || !workloadVersion(input.expectedVersion)))) {
    return Promise.resolve(workloadFailure.INVALID);
  }
  if (input.participationId === null && (input.expectedVersion !== 0 || !segments.length ||
    !WORKLOAD_PHASES.includes(input.phase) || !WORKLOAD_JOB_LEVELS.includes(input.requiredLevel) ||
    !input.assignee || (input.assignee.kind === "PERSON" ? !workloadId(input.assignee.userId) :
      input.assignee.kind !== "PLACEHOLDER" || !workloadId(input.assignee.slotId) || input.assignee.requiredLevel !== input.requiredLevel))) {
    return Promise.resolve(workloadFailure.INVALID);
  }
  return mutateWorkloadProgram(db, session, input, "ASSIGN", "PARTICIPATION_SEGMENTS_SAVED", async (tx) => {
    const { programId, participationId } = input;
    const startsOn = workloadDate(input.effectiveOn);
    if (participationId) await tx.$queryRaw`SELECT id FROM "WorkloadParticipation" WHERE id = ${participationId} AND "programId" = ${programId} FOR UPDATE`;

    const prior = participationId ? await tx.workloadParticipation.findUnique({
      where: { id: participationId, programId },
      include: { segments: { where: { endsOn: { gte: startsOn } }, orderBy: { startsOn: "asc" } } },
    }) : null;
    if (participationId && (!prior || prior.version !== input.expectedVersion)) return workloadFailure.STALE;
    const through = [prior?.segments.at(-1)?.endsOn, segments.length ? workloadDate(segments.at(-1)!.endsOn) : null]
      .filter((date): date is Date => !!date).reduce<Date | null>((end, date) => !end || date > end ? date : end, null);
    if (through && await hasWorkloadPeriodLock(tx, startsOn, through)) return workloadFailure.PERIOD_LOCKED;

    let id: string;
    let version: number;
    if (input.participationId === null) {
      const userId = input.assignee.kind === "PERSON" ? input.assignee.userId : null;
      const slotId = input.assignee.kind === "PLACEHOLDER" ? input.assignee.slotId : null;
      const assigneeKey = userId ? "PERSON:" + userId : "SLOT:" + slotId;
      if (userId && !await tx.user.findUnique({ where: { id: userId, isActive: true, deletedAt: null }, select: { id: true } })) {
        return workloadFailure.INVALID;
      }
      if (await tx.workloadParticipation.findUnique({ where: { programId_phase_assigneeKey: { programId, phase: input.phase, assigneeKey } } })) {
        return workloadFailure.STALE;
      }
      ({ id, version } = await tx.workloadParticipation.create({ data: {
        programId, phase: input.phase, assigneeKey, userId, slotId, requiredLevel: input.requiredLevel,
      } }));
    } else {
      ({ id, version } = await tx.workloadParticipation.update({
        where: { id: input.participationId, programId, version: input.expectedVersion }, data: { version: { increment: 1 } },
      }));
      const previousDay = workloadDate(addDays(input.effectiveOn, -1));
      await tx.participationSegment.updateMany({
        where: { participationId: id, startsOn: { lt: startsOn }, endsOn: { gte: startsOn } },
        data: { endsOn: previousDay, version: { increment: 1 } },
      });
      await tx.participationSegment.deleteMany({ where: { participationId: id, startsOn: { gte: startsOn } } });
    }

    const additions = await tx.participationSegment.createManyAndReturn({ data: segments.map((segment) => ({
      participationId: id, sizingRole: segment.sizingRole, intensity: segment.intensity, adjustmentFactor: segment.adjustmentFactor, startsOn: workloadDate(segment.startsOn), endsOn: workloadDate(segment.endsOn),
      adjustmentReason: segment.adjustmentReason?.trim() || null,
    })) });
    const before = prior?.segments.map((segment) => ({ ...segment, startsOn: workloadDay(segment.startsOn),
      endsOn: workloadDay(segment.endsOn), adjustmentFactor: segment.adjustmentFactor.toString() })) ?? null;
    const after = additions.map((segment) => ({ ...segment, startsOn: workloadDay(segment.startsOn),
      endsOn: workloadDay(segment.endsOn), adjustmentFactor: segment.adjustmentFactor.toString() }));
    return { ok: true, value: { before, after, receipt: { id, version, segmentIds: additions.map((segment) => segment.id) } } };
  });
}
