import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { requireWorkloadPlanningActor } from "./access";
import { loadCompanyWorkloadInputs } from "./loadData";
import { inWorkloadTransaction, type WorkloadWriteDb } from "./programMutation";
import { getPublishedWorkloadPolicy, hasWorkloadPeriodLock, lockWorkloadSettingsTx } from "./settings";
import { endOfMonth, isISODate, rangeOverlaps, todayVN } from "./timelineDates";
import { WORKLOAD_JOB_LEVELS, WORKLOAD_PHASES, type WorkloadJobLevel, type WorkloadPhase } from "./types";
import { workloadDate, workloadDay, workloadFailure, workloadId, workloadVersion } from "./validation";

type Tx = Prisma.TransactionClient;
type Session = { id: string };
type Key = { teamId: string; month: string; programTypeCode: string; tier: string; phase: WorkloadPhase };
type Stamp = { expectedVersion: number; requestKey: string };
type Plan = Stamp & Key & { goalCount: number };
type Match = Stamp & { rowId: string; programId: string };
type Override = Stamp & { rowId: string; level: WorkloadJobLevel; points: number | null; reason: string };
type AuditValue = { id: string; version: number };
type Candidate = { programId: string; programTypeCode: string; tier: string; phase: WorkloadPhase; layer: "CONFIRMED" | "BIDDING" | "FORECAST" };

const monthDate = (month: string) => month + "-01";
function validMonth(month: unknown): month is string {
  return typeof month === "string" && month.length === 7 && isISODate(monthDate(month));
}
function validKey(key: Key) {
  return workloadId(key.teamId) && validMonth(key.month) && workloadId(key.programTypeCode) && workloadId(key.tier) && WORKLOAD_PHASES.includes(key.phase);
}
const scopeFrom = ({ teamId, month, programTypeCode, tier, phase }: Key) => ({ teamId, month: workloadDate(monthDate(month)), programTypeCode, tier, phase });

async function eligibleSources(tx: Tx, user: Session, input: Key, asOf: Date, programId?: string) {
  const start = monthDate(input.month);
  const finish = endOfMonth(start);
  const programs = await tx.workloadProgram.findMany({
    where: { teamId: input.teamId, tier: input.tier, ...(programId ? { id: programId } : {}) }, select: { id: true }, take: 2_001,
  });
  if (programs.length > 2_000) throw new Error("Demand source set too large");
  const scope = programs.map(({ id }) => id);
  if (!scope.length) return { ok: true as const, value: [] as Candidate[] };
  const data = await loadCompanyWorkloadInputs(tx, user, { from: start, to: finish, asOf, programIds: scope });
  if (!data.ok) return data;
  const bindings = data.bindings.filter(({ phase }) => phase === input.phase);
  const ids = (kind: typeof bindings[number]["kind"]) => [...new Set(bindings.filter((row) => row.kind === kind).map(({ sourceId }) => sourceId))];
  const [projects, opportunities, events] = await Promise.all([
    tx.project.findMany({ where: { id: { in: ids("PROJECT") } }, select: { id: true, type: true, executionStartAt: true, executionEndAt: true } }),
    tx.opportunity.findMany({ where: { id: { in: ids("OPPORTUNITY") } }, select: {
      id: true, programTypeCode: true, briefReceivedAt: true, proposalPlannedAt: true, proposalDueAt: true,
    } }),
    tx.expectedEvent.findMany({ where: { id: { in: ids("EXPECTED_EVENT") } }, select: { id: true, programTypeCode: true, date: true } }),
  ]);
  const dateRanges = new Map<string, { code: string | null; start: Date | null; finish: Date | null }>();
  for (const row of projects) dateRanges.set("PROJECT:" + row.id,
    { code: row.type, start: row.executionStartAt, finish: row.executionEndAt ?? row.executionStartAt });
  for (const row of opportunities) {
    const end = row.proposalDueAt ?? row.proposalPlannedAt ?? row.briefReceivedAt;
    dateRanges.set("OPPORTUNITY:" + row.id, { code: row.programTypeCode, start: row.briefReceivedAt ?? row.proposalPlannedAt ?? end, finish: end });
  }
  for (const row of events) dateRanges.set("EXPECTED_EVENT:" + row.id, { code: row.programTypeCode, start: row.date, finish: row.date });

  const possible = new Map<string, Candidate>();
  const perProgram = Map.groupBy(bindings, ({ programId }) => programId);
  const preference = { CONFIRMED: 3, BIDDING: 2, FORECAST: 1 } as const;
  function add(programId: string, layer: Candidate["layer"]) {
    const existing = possible.get(programId);
    if (!existing || preference[existing.layer] < preference[layer]) {
      possible.set(programId, { programId, layer, programTypeCode: input.programTypeCode, tier: input.tier, phase: input.phase });
    }
  }
  for (const day of [...data.taskDays, ...data.forecastTaskDays]) {
    if (day.phase === input.phase && day.planned && day.programTypeCode === input.programTypeCode) {
      if ("label" in day) add(day.programId, "FORECAST");
      else for (const binding of perProgram.get(day.programId) ?? []) {
        if (workloadDay(binding.effectiveFrom) <= day.on && (!binding.effectiveTo || workloadDay(binding.effectiveTo) >= day.on)) {
          add(day.programId, binding.layer);
        }
      }
    }
  }
  for (const binding of bindings) {
    const row = dateRanges.get(binding.kind + ":" + binding.sourceId);
    if (!row?.start || !row.finish || row.code !== input.programTypeCode) continue;
    const startOn = todayVN(row.start);
    const finishOn = todayVN(row.finish);
    const bindingStart = workloadDay(binding.effectiveFrom);
    const bindingEnd = binding.effectiveTo ? workloadDay(binding.effectiveTo) : finish;
    const boundedStart = startOn > bindingStart ? startOn : bindingStart;
    const boundedEnd = finishOn < bindingEnd ? finishOn : bindingEnd;
    if (boundedStart <= boundedEnd && rangeOverlaps(boundedStart, boundedEnd, start, finish)) add(binding.programId, binding.layer);
  }
  return { ok: true as const, value: [...possible.values()].sort((a, b) => a.programId.localeCompare(b.programId)) };
}

function templatePoints(policy: Awaited<ReturnType<typeof getPublishedWorkloadPolicy>> | null, key: Key, level: WorkloadJobLevel) {
  return policy?.payload.demandTemplates?.find((row) =>
    row.programTypeCode === key.programTypeCode && row.tier === key.tier && row.phase === key.phase && row.level === level,
  )?.points ?? null;
}

async function demandWrite(
  db: WorkloadWriteDb, session: Session, input: Stamp, kind: string, getScope: (tx: Tx) => Promise<{ teamId: string; month: Date } | null>,
  change: (tx: Tx, actorId: string) => Promise<{ before: Prisma.InputJsonValue | null; after: Prisma.InputJsonObject; receipt: AuditValue } | null>,
) {
  if (!workloadId(input.requestKey) || !(input.expectedVersion === 0 || workloadVersion(input.expectedVersion))) return workloadFailure.INVALID;
  return inWorkloadTransaction(db, async (tx) => {
    await lockWorkloadSettingsTx(tx);
    const ready = await requireWorkloadPlanningActor(tx, session);
    if (!ready.ok) return ready;
    const scope = await getScope(tx);
    if (!scope || !(ready.actor.role === "ADMIN" || ready.actor.managedTeamIds.includes(scope.teamId))) return workloadFailure.FORBIDDEN;
    const hash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
    const prior = await tx.workloadAudit.findUnique({ where: { idempotencyKey: input.requestKey } });
    if (prior) {
      const data = prior.after as { hash?: string; receipt?: AuditValue } | null;
      return prior.actorId === session.id && prior.kind === kind && data?.hash === hash && data.receipt
        ? { ok: true as const, value: data.receipt } : workloadFailure.STALE;
    }
    const on = workloadDay(scope.month);
    if (await hasWorkloadPeriodLock(tx, scope.month, workloadDate(endOfMonth(on)))) return workloadFailure.PERIOD_LOCKED;
    const event = await change(tx, ready.actor.id);
    if (!event) return workloadFailure.STALE;
    await tx.workloadAudit.create({ data: { kind, entityType: "WORKLOAD_DEMAND", entityId: event.receipt.id, actorId: session.id,
      idempotencyKey: input.requestKey, before: event.before ?? undefined, after: { ...event.after, hash, receipt: event.receipt } } });
    return { ok: true as const, value: event.receipt };
  });
}

export function saveDemandPlan(db: WorkloadWriteDb, session: Session, input: Plan) {
  if (!validKey(input) || !Number.isSafeInteger(input.goalCount) || input.goalCount < 0 || input.goalCount > 100_000) {
    return Promise.resolve(workloadFailure.INVALID);
  }
  const key = scopeFrom(input);
  return demandWrite(db, session, input, "DEMAND_PLAN_SAVED",
    async (tx) => await tx.salesTeam.count({ where: { id: key.teamId } }) ? key : null,
    async (tx) => {
      const prior = await tx.demandPlanRow.findUnique({ where: { teamId_month_programTypeCode_tier_phase: key } });
      if ((prior?.version ?? 0) !== input.expectedVersion) return null;
      const data = { goalCount: input.goalCount };
      const result = prior
        ? await tx.demandPlanRow.update({ where: { id: prior.id, version: prior.version }, data: { ...data, version: { increment: 1 } } })
        : await tx.demandPlanRow.create({ data: { ...key, ...data } });
      return { before: prior ? { goalCount: prior.goalCount } : null, after: { ...data, month: input.month },
        receipt: { id: result.id, version: result.version } };
    });
}

export function confirmDemandMatch(db: WorkloadWriteDb, session: Session, input: Match, asOf = new Date()) {
  if (!workloadId(input.rowId) || !workloadId(input.programId) || !Number.isFinite(asOf.getTime())) return Promise.resolve(workloadFailure.INVALID);
  const where = { id: input.rowId };
  return demandWrite(db, session, input, "DEMAND_SOURCE_MATCHED", (tx) => tx.demandPlanRow.findUnique({ where }),
    async (tx, actorId) => {
      const row = await tx.demandPlanRow.findUnique({ where });
      if (!row || row.version !== input.expectedVersion) return null;
      const existing = await tx.demandSourceMatch.findUnique({ where: { teamId_workMonth_phase_canonicalProgramId: {
        teamId: row.teamId, workMonth: row.month, phase: row.phase, canonicalProgramId: input.programId,
      } } });
      if (existing) return null;
      const candidates = await eligibleSources(tx, session, { ...row, month: workloadDay(row.month).slice(0, 7) }, asOf, input.programId);
      if (!candidates.ok || !candidates.value.some(({ programId }) => programId === input.programId)) return null;
      const matched = await tx.demandSourceMatch.create({ data: { rowId: row.id, teamId: row.teamId, workMonth: row.month,
        phase: row.phase, canonicalProgramId: input.programId, confirmedById: actorId } });
      const updated = await tx.demandPlanRow.update({ where: { ...where, version: row.version }, data: { version: { increment: 1 } } });
      return { before: null, after: { rowId: row.id, matchId: matched.id, programId: input.programId },
        receipt: { id: updated.id, version: updated.version } };
    });
}

export function saveDemandOverride(db: WorkloadWriteDb, session: Session, input: Override) {
  if (!workloadId(input.rowId) || !WORKLOAD_JOB_LEVELS.includes(input.level) || !workloadId(input.reason) ||
    (input.points !== null && (typeof input.points !== "number" || !Number.isFinite(input.points) || input.points < 0 ||
      input.points >= 1e8 || input.points !== Number(input.points.toFixed(4))))) return Promise.resolve(workloadFailure.INVALID);
  const where = { id: input.rowId };
  return demandWrite(db, session, input, "DEMAND_LEVEL_OVERRIDDEN", (tx) => tx.demandPlanRow.findUnique({ where }),
    async (tx) => {
      const row = await tx.demandPlanRow.findUnique({ where });
      if (!row || row.version !== input.expectedVersion) return null;
      const on = workloadDay(row.month);
      const currentPolicy = await getPublishedWorkloadPolicy(tx, on);
      const key = { rowId: row.id, level: input.level };
      const before = await tx.demandLevelOverride.findUnique({ where: { rowId_level: key } });
      const after = { points: input.points, reason: input.reason.trim(), policyVersion: currentPolicy?.version ?? null,
        baselinePoints: templatePoints(currentPolicy, { ...row, month: on.slice(0, 7) }, input.level) };
      await tx.demandLevelOverride.upsert({ where: { rowId_level: key }, create: { ...key, ...after },
        update: { ...after, version: { increment: 1 } } });
      const updated = await tx.demandPlanRow.update({ where: { ...where, version: row.version }, data: { version: { increment: 1 } } });
      return { before: before ? { points: before.points?.toNumber() ?? null, reason: before.reason, policyVersion: before.policyVersion,
        baselinePoints: before.baselinePoints?.toNumber() ?? null } : null,
        after: { ...after, rowId: row.id, level: input.level }, receipt: { id: updated.id, version: updated.version } };
    });
}

export function queryDemandPlan(db: WorkloadWriteDb, session: Session, key: Key, asOf = new Date()) {
  if (!validKey(key) || !Number.isFinite(asOf.getTime())) return Promise.resolve(workloadFailure.INVALID);
  return inWorkloadTransaction(db, async (tx) => {
    const ready = await requireWorkloadPlanningActor(tx, session);
    if (!ready.ok) return ready;
    const found = await tx.demandPlanRow.findUnique({
      where: { teamId_month_programTypeCode_tier_phase: scopeFrom(key) },
      include: { matches: { orderBy: { id: "asc" } }, overrides: true },
    });
    const sources = await eligibleSources(tx, session, key, asOf);
    if (!sources.ok) return sources;
    const matches = found?.matches ?? [];
    const ids = new Set(matches.map(({ canonicalProgramId }) => canonicalProgramId));
    const suggestions = sources.value.filter(({ programId }) => !ids.has(programId));
    const goalCount = found?.goalCount ?? 0;
    const confirmed = ids.size;
    const remaining = Math.max(goalCount - confirmed, 0);
    const policy = await getPublishedWorkloadPolicy(tx, monthDate(key.month));
    const levels = WORKLOAD_JOB_LEVELS.map((level) => {
      const override = found?.overrides.find((row) => row.level === level);
      const baseline = templatePoints(policy, key, level);
      const templateEstimate = remaining === 0 ? 0 : baseline === null ? null : baseline * remaining;
      return {
        level, baseline, estimate: remaining === 0 ? 0 : override ? override.points?.toNumber() ?? null : templateEstimate,
        override: override ? { points: override.points?.toNumber() ?? null, reason: override.reason,
          version: override.version, policyVersion: override.policyVersion, baselinePoints: override.baselinePoints?.toNumber() ?? null } : null,
      };
    });
    return { ok: true as const, value: {
      key, row: found ? { id: found.id, version: found.version } : null, goalCount, confirmed, remaining, levels,
      sourceCount: new Set([...ids, ...sources.value.map(({ programId }) => programId)]).size,
      reconciliation: suggestions.length ? "UNRECONCILED" as const : "RECONCILED" as const,
      matches: matches.map(({ id, canonicalProgramId, confirmedAt }) => ({ id, programId: canonicalProgramId, confirmedAt: confirmedAt.toISOString() })),
      suggestions, canManage: ready.actor.role === "ADMIN" || ready.actor.managedTeamIds.includes(key.teamId),
    } };
  });
}
