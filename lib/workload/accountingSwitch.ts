import type { Prisma } from "@prisma/client";
import { assertOwnerAccess } from "../taskAccess";
import { requireWorkloadPlanningActor } from "./access";
import { buildCoverageCells, evaluateCoverage } from "./coverage";
import { calculateWorkload } from "./engine";
import { loadCompanyWorkloadInputs } from "./loadData";
import { workloadCan } from "./policy";
import { summarizePreviewChange, workloadPreviewHash } from "./preview";
import { inWorkloadTransaction, mutateWorkloadProgram, type ProgramMutation, type WorkloadWriteDb } from "./programMutation";
import { hasWorkloadPeriodLock } from "./settings";
import { addDays, diffDays, isISODate, todayVN } from "./timelineDates";
import type { WorkloadAccountingSource } from "./types";
import { workloadDate, workloadDay, workloadFailure, workloadId, workloadVersion } from "./validation";

type Tx = Prisma.TransactionClient;
type Session = { id: string };
export type AccountingSwitchRequest = ProgramMutation & {
  participationId: string;
  expectedParticipationVersion: number;
  effectiveOn: string;
  target: WorkloadAccountingSource;
};
type ApplySwitchRequest = AccountingSwitchRequest & { previewToken: string };

function validRequest(input: AccountingSwitchRequest, asOf: Date) {
  return Number.isFinite(asOf.getTime()) && isISODate(input.effectiveOn) && input.effectiveOn >= todayVN(asOf) &&
    workloadId(input.programId) && workloadId(input.participationId) && workloadId(input.requestKey) &&
    workloadVersion(input.expectedProgramVersion) && workloadVersion(input.expectedParticipationVersion) &&
    (input.target === "TOTAL" || input.target === "TASK");
}

export async function authorizeAccountingSwitch(tx: Tx, session: Session, input: AccountingSwitchRequest) {
  const access = await requireWorkloadPlanningActor(tx, session);
  if (!access.ok) return access;
  const { actor } = access;
  const program = await tx.workloadProgram.findUnique({ where: { id: input.programId }, select: { id: true, teamId: true, version: true } });
  if (!program || !workloadCan(true, actor, "SWITCH_ACCOUNTING", { programId: program.id, teamId: program.teamId, assigneeUserId: null })) {
    return workloadFailure.FORBIDDEN;
  }
  const from = workloadDate(input.effectiveOn);
  const participation = await tx.workloadParticipation.findFirst({
    where: { id: input.participationId, programId: program.id },
    include: { segments: { orderBy: { startsOn: "asc" } }, sourceIntervals: { orderBy: { startsOn: "asc" } } },
  });
  if (program.version !== input.expectedProgramVersion || participation?.version !== input.expectedParticipationVersion) {
    return workloadFailure.STALE;
  }
  const through = participation.segments.at(-1)?.endsOn;
  if (!through || !participation.segments.some(({ startsOn, endsOn }) => startsOn <= from && endsOn >= from) ||
    diffDays(input.effectiveOn, workloadDay(through)) >= 366) return workloadFailure.INVALID;
  const bindings = await tx.sourceBinding.findMany({ where: {
    programId: program.id, phase: participation.phase, effectiveFrom: { lte: through },
    OR: [{ effectiveTo: null }, { effectiveTo: { gte: from } }],
  }, take: 151, orderBy: { id: "asc" } });
  if (!bindings.length || bindings.length > 150 ||
    !bindings.some(({ effectiveFrom }) => effectiveFrom <= from)) return workloadFailure.FORBIDDEN;
  for (const binding of bindings) {
    const owner = binding.kind === "EXPECTED_EVENT"
      ? await tx.expectedEvent.findUnique({ where: { id: binding.sourceId }, select: { clientId: true } })
      : { kind: binding.kind, id: binding.sourceId };
    if (!owner) return workloadFailure.FORBIDDEN;
    const native = await assertOwnerAccess(tx, actor, "clientId" in owner ? { kind: "CLIENT", id: owner.clientId } : owner, "VIEW");
    if (!("ok" in native)) return workloadFailure.FORBIDDEN;
  }
  if (await hasWorkloadPeriodLock(tx, from, through)) return workloadFailure.PERIOD_LOCKED;
  const interval = participation.sourceIntervals.find(({ startsOn, endsOn }) => startsOn <= from && endsOn >= from);
  const past = participation.sourceIntervals.some(({ startsOn }) => startsOn < from);
  if (participation.sourceIntervals.some(({ startsOn }) => startsOn > from) || interval && interval.endsOn > through ||
    !interval && past) return workloadFailure.STALE;
  const previousSource = interval?.source ?? "TOTAL";
  if (previousSource === input.target) return workloadFailure.INVALID;
  return { ok: true as const, actor, from, through, interval, participation, bindings, previousSource };
}

async function evaluateAccountingSwitch(tx: Tx, session: Session, input: AccountingSwitchRequest, asOf: Date) {
  const access = await authorizeAccountingSwitch(tx, session, input);
  if (!access.ok) return access;
  const { actor, participation, through, interval, bindings, previousSource } = access;
  const from = input.effectiveOn;
  const to = workloadDay(through);
  const data = await loadCompanyWorkloadInputs(tx, session, { from, to, asOf, prepareOfficial: false });
  if (!data.ok) return data;
  const isProgramPhase = ({ programId, phase }: { programId: string; phase: string }) =>
    programId === input.programId && phase === participation.phase;
  const coverage = evaluateCoverage(buildCoverageCells({
    taskDays: data.taskDays.filter(isProgramPhase), responsibilityDays: data.responsibilityDays.filter(isProgramPhase), templates: data.templates,
  }));
  const evaluation = { ...data, allocationDays: data.allocationDays.map((row) => row.participationId === participation.id
    ? { ...row, source: input.target } : row) };
  const assigned = evaluation.allocationDays.filter(({ participationId }) => participationId === participation.id);
  const expectedDates = data.days.filter(({ date }) => participation.segments.some(({ startsOn, endsOn }) =>
    startsOn <= date && endsOn >= date));
  const completeTotal = assigned.length === expectedDates.length && assigned.length > 0 &&
    calculateWorkload({ ...evaluation, allocationDays: assigned }).daily.every(({ completePoints }) => completePoints !== null);
  const canApply = input.target === "TASK" ? coverage.status === "COMPLETE" && completeTotal : completeTotal;
  const comparison = summarizePreviewChange(data, evaluation, participation.userId ? [participation.userId] : []).comparison;
  const stamp = {
    from, to, target: input.target, programId: input.programId, participationId: participation.id,
    programVersion: input.expectedProgramVersion, participationVersion: participation.version,
    actor: { id: actor.id, role: actor.role, teams: [...actor.managedTeamIds].sort(), programs: [...actor.coordinatedProgramIds].sort() },
    bindings: bindings.map(({ id, version }) => [id, version]), priorInterval: interval && [interval.id, interval.version],
    policies: data.policyVersions,
    segments: participation.segments.map(({ id, version }) => [id, version]), coverage,
    comparison, today: todayVN(asOf),
  };
  return { ok: true as const, access, value: {
    hash: workloadPreviewHash(stamp), label: "PROPOSED" as const, canApply, from, to,
    previousSource, target: input.target, coverage, comparison, policies: data.policyVersions,
  } };
}

export function previewAccountingSwitch(db: WorkloadWriteDb, session: Session, input: AccountingSwitchRequest, asOf = new Date()) {
  if (!validRequest(input, asOf)) return Promise.resolve(workloadFailure.INVALID);
  return inWorkloadTransaction(db, async (tx) => {
    const result = await evaluateAccountingSwitch(tx, session, input, asOf);
    return result.ok ? { ok: true as const, value: result.value } : result;
  });
}

export function applyAccountingSwitch(db: WorkloadWriteDb, session: Session, input: ApplySwitchRequest, asOf = new Date()) {
  if (!validRequest(input, asOf) || !workloadId(input.previewToken)) return Promise.resolve(workloadFailure.INVALID);
  return mutateWorkloadProgram(db, session, input, "SWITCH_ACCOUNTING", "ACCOUNTING_SOURCE_SWITCHED", async (tx) => {
    await tx.$queryRaw`SELECT id FROM "WorkloadParticipation" WHERE id = ${input.participationId} AND "programId" = ${input.programId} FOR UPDATE`;
    const evaluated = await evaluateAccountingSwitch(tx, session, input, asOf);
    if (!evaluated.ok) return evaluated;
    if (evaluated.value.hash !== input.previewToken) return workloadFailure.STALE;
    if (!evaluated.value.canApply) return input.target === "TOTAL" ? workloadFailure.TOTAL_NOT_CONFIGURED : workloadFailure.INSUFFICIENT_COVERAGE;
    const { participation, interval, from, through, previousSource } = evaluated.access;
    const previousDay = workloadDate(addDays(input.effectiveOn, -1));
    if (interval) {
      const where = { id: interval.id, version: interval.version, participationId: participation.id };
      if (interval.startsOn < from) {
        await tx.accountingSourceInterval.update({ where, data: { endsOn: previousDay, version: { increment: 1 } } });
      } else {
        await tx.accountingSourceInterval.delete({ where });
      }
    } else {
      const beginning = participation.segments[0]?.startsOn;
      if (beginning && beginning <= previousDay && !await hasWorkloadPeriodLock(tx, beginning, previousDay)) {
        await tx.accountingSourceInterval.create({ data: {
          participationId: participation.id, source: "TOTAL", startsOn: beginning, endsOn: previousDay,
        } });
      }
    }
    const next = await tx.accountingSourceInterval.create({ data: {
      participationId: participation.id, source: input.target, startsOn: from, endsOn: through,
    } });
    const saved = await tx.workloadParticipation.update({
      where: { id: participation.id, version: participation.version }, data: { version: { increment: 1 } },
      select: { version: true },
    });
    return { ok: true, value: {
      before: { source: previousSource, intervalId: interval?.id ?? null },
      after: { target: input.target, effectiveOn: input.effectiveOn, endOn: workloadDay(through),
        policyVersions: evaluated.value.policies, previewToken: evaluated.value.hash },
      receipt: { intervalId: next.id, participationId: participation.id, participationVersion: saved.version, source: next.source },
    } };
  });
}
