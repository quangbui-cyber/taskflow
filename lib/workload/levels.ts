import type { Prisma } from "@prisma/client";
import type { WorkloadWriteDb } from "./programMutation";
import { assertOwnerAccess } from "../taskAccess";
import { requireWorkloadPlanningActor } from "./access";
import { calculateWorkload, type WorkloadDailyRow } from "./engine";
import { loadCompanyWorkloadInputs } from "./loadData";
import { getPublishedWorkloadPolicy } from "./settings";
import { diffDays, endOfMonth, isISODate, todayVN } from "./timelineDates";
import { WORKLOAD_JOB_LEVELS, WORKLOAD_LOAD_LAYERS, type WorkloadJobLevel } from "./types";
import { workloadDate, workloadDay, workloadFailure, workloadId } from "./validation";

type Filters = { monthFrom: string; monthTo: string; team?: string; includeForecast?: boolean; asOf?: Date };
type Demand = { points: number; complete: boolean };
const iso = (month: string) => month + "-01";
const byPersonDay = ({ userId, on }: { userId: string | null; on: string }) => JSON.stringify([userId, on]);
const byLevelMonth = (month: string, level: WorkloadJobLevel) => month + ":" + level;
const emptyDemand = (): Demand => ({ points: 0, complete: true });

function teamSupply(capacity: number | null, uses: readonly WorkloadDailyRow[], home: string | undefined, selected: string,
  teamByProgram: ReadonlyMap<string, string | null>): number | undefined | null {
  const outside = uses.filter((row) => teamByProgram.get(row.programId) !== home);
  const own = uses.filter((row) => teamByProgram.get(row.programId) === selected);
  if (home !== selected && !own.length) return undefined;
  if (capacity === null || outside.some(({ completePoints }) => completePoints === null)) return null;
  const accounted = outside.reduce((sum, row) => sum + row.points, 0);
  if (home === selected) return Math.max(0, capacity - accounted);
  const use = own.reduce((sum, row) => sum + row.points, 0);
  return accounted > capacity && accounted > 0 ? use * capacity / accounted : use;
}

export async function queryLevelDemand(db: WorkloadWriteDb, session: { id: string }, opts: Filters) {
  const from = iso(opts.monthFrom);
  const toStart = iso(opts.monthTo);
  const asOf = opts.asOf ?? new Date();
  if (!isISODate(from) || !isISODate(toStart) || from > toStart ||
    diffDays(from, endOfMonth(toStart)) >= 366 || (opts.team && !workloadId(opts.team)) || !Number.isFinite(asOf.getTime())) return workloadFailure.INVALID;
  const to = endOfMonth(toStart);
  const query = async (tx: Prisma.TransactionClient) => {
    const ready = await requireWorkloadPlanningActor(tx, session);
    if (!ready.ok) return ready;
    const { actor } = ready;
    const [people, accounts, teams, plans] = await Promise.all([
      tx.user.findMany({ where: { isActive: true, deletedAt: null }, select: { id: true, name: true }, orderBy: { name: "asc" }, take: 2_001 }),
      tx.account.findMany({ where: { userId: { not: null } }, select: { userId: true, teamId: true } }),
      tx.salesTeam.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
      tx.demandPlanRow.findMany({ where: { month: { gte: workloadDate(from), lte: workloadDate(to) }, ...(opts.team ? { teamId: opts.team } : {}) },
        include: { overrides: true, _count: { select: { matches: true } } }, orderBy: [{ month: "asc" }, { id: "asc" }], take: 2_001 }),
    ]);
    if (people.length > 2_000 || plans.length > 2_000) throw new Error("Level demand scope is too large");
    const data = await loadCompanyWorkloadInputs(tx, session, { from, to, asOf, previewUserIds: people.map(({ id }) => id) });
    if (!data.ok) return data;
    const work = calculateWorkload(data);
    const teamByProgram = new Map(data.programs.map(({ id, teamId }) => [id, teamId]));
    const homeByUser = new Map(accounts.flatMap(({ userId, teamId }) => userId ? [[userId, teamId] as const] : []));
    const usage = Map.groupBy(work.daily.filter((row) => row.userId && row.layer !== "FORECAST"), byPersonDay);
    const dayCapacity = new Map(work.capacities.map((row) => [byPersonDay(row), row]));
    const supply = new Map<string, Demand>();
    const unclassifiedMonths = new Set<string>();
    for (const row of work.capacities) {
      const month = row.on.slice(0, 7);
      const amount = opts.team ? teamSupply(row.points, usage.get(byPersonDay(row)) ?? [], homeByUser.get(row.userId), opts.team, teamByProgram) : row.points;
      if (amount === undefined) continue;
      if (!row.level) { unclassifiedMonths.add(month); continue; }
      const key = byLevelMonth(month, row.level);
      const summary = supply.get(key) ?? emptyDemand();
      supply.set(key, { points: summary.points + (amount ?? 0), complete: summary.complete && amount !== null });
    }
    const inTeam = ({ programId }: { programId: string }) => !opts.team || teamByProgram.get(programId) === opts.team;
    const inLayer = ({ layer }: { layer: string }) => opts.includeForecast || layer !== "FORECAST";
    const countedRows = work.daily.filter((row) => inTeam(row) && inLayer(row));
    const inWorkMonth = new Map<string, Set<string>>();
    for (const row of [...countedRows, ...data.taskDays.filter((row) => row.planned && inTeam(row)),
      ...(opts.includeForecast ? data.forecastTaskDays.filter(inTeam) : [])]) {
      const month = row.on.slice(0, 7);
      const programs = inWorkMonth.get(month) ?? new Set<string>();
      programs.add(row.programId);
      inWorkMonth.set(month, programs);
    }
    const peopleByMonth = new Map<string, Set<string>>();
    const demand = new Map<string, Record<"CONFIRMED" | "BIDDING" | "FORECAST" | "UNMATCHED_PLAN", Demand>>();
    function entry(month: string, level: WorkloadJobLevel) {
      const key = byLevelMonth(month, level);
      const current = demand.get(key) ?? { CONFIRMED: emptyDemand(), BIDDING: emptyDemand(),
        FORECAST: emptyDemand(), UNMATCHED_PLAN: emptyDemand() };
      demand.set(key, current);
      return current;
    }
    for (const row of countedRows) {
      const month = row.on.slice(0, 7);
      const cell = entry(month, row.requiredLevel)[row.layer];
      cell.points += row.points;
      cell.complete &&= row.completePoints !== null;
      const actualLevel = row.userId ? dayCapacity.get(byPersonDay(row))?.level : null;
      if (actualLevel && actualLevel !== row.requiredLevel) {
        const key = byLevelMonth(month, row.requiredLevel);
        const people = peopleByMonth.get(key) ?? new Set<string>();
        people.add(JSON.stringify([row.userId, row.programId, row.phase]));
        peopleByMonth.set(key, people);
      }
    }
    const summaries = new Map<string, { goal: number; matched: number; unmatched: number }>();
    const months = [...new Set(data.days.map(({ on }) => on.slice(0, 7)))];
    const policyByMonth = new Map(await Promise.all(months.map(async (month) => [month, await getPublishedWorkloadPolicy(tx, iso(month))] as const)));
    const planKeys = plans.map((row) => {
      const month = workloadDay(row.month).slice(0, 7);
      const confirmed = row._count.matches;
      const remaining = Math.max(row.goalCount - confirmed, 0);
      const summary = summaries.get(month) ?? { goal: 0, matched: 0, unmatched: 0 };
      summary.goal += row.goalCount;
      summary.matched += confirmed;
      summary.unmatched += remaining;
      summaries.set(month, summary);
      if (remaining) {
        const configs = policyByMonth.get(month)?.payload.demandTemplates?.filter((config) =>
          config.programTypeCode === row.programTypeCode && config.tier === row.tier && config.phase === row.phase) ?? [];
        for (const level of WORKLOAD_JOB_LEVELS) {
          const configured = configs.find((config) => config.level === level);
          const override = row.overrides.find((config) => config.level === level);
          const points = override ? override.points?.toNumber() ?? null : configured?.points == null ? null : configured.points * remaining;
          const target = entry(month, level).UNMATCHED_PLAN;
          target.points += points ?? 0;
          target.complete &&= points !== null;
        }
      }
      return { id: row.id, teamId: row.teamId, month, programTypeCode: row.programTypeCode, tier: row.tier, phase: row.phase };
    });
    const officialPrograms = new Set(data.bindings.filter((binding) => inLayer(binding)).map(({ programId }) => programId));
    const unresolved = new Set(work.coverageCells.filter((cell) =>
      inTeam(cell) && officialPrograms.has(cell.programId) && cell.missing.length > 0).map(({ on }) => on.slice(0, 7)));
    const scopedUsages = new Set(countedRows.map(({ programId }) => programId));
    const projects = await tx.project.findMany({
      where: { id: { in: data.bindings.filter(({ kind, programId }) => kind === "PROJECT" && scopedUsages.has(programId)).map(({ sourceId }) => sourceId) } },
      select: { id: true, name: true },
    });
    const user = await tx.user.findUniqueOrThrow({ where: { id: actor.id } });
    const projectNames = new Map(projects.map(({ id, name }) => [id, name]));
    const safeSources = [];
    for (const programId of scopedUsages) {
      const project = data.bindings.find((binding) => binding.kind === "PROJECT" && binding.programId === programId);
      const name = project ? projectNames.get(project.sourceId) : undefined;
      const authorized = project && name && "ok" in await assertOwnerAccess(tx, user, { kind: "PROJECT", id: project.sourceId }, "VIEW");
      safeSources.push({ programId, name: name ?? "Chương trình dự kiến", href: authorized ? "/projects/" + project.sourceId : null });
    }
    const canManage = !!opts.team && (actor.role === "ADMIN" || actor.managedTeamIds.includes(opts.team));
    return { ok: true as const, value: {
      asOf: todayVN(asOf), months: months.map((month) => ({
        month, projectCount: inWorkMonth.get(month)?.size ?? 0, plan: summaries.get(month) ?? { goal: 0, matched: 0, unmatched: 0 },
        levels: WORKLOAD_JOB_LEVELS.map((level) => {
          const key = byLevelMonth(month, level);
          const row = entry(month, level);
          const cap = supply.get(key);
          const capacity = cap && cap.complete && !unclassifiedMonths.has(month) ? cap.points : null;
          const active = [...WORKLOAD_LOAD_LAYERS.filter((layer) => layer !== "FORECAST" || opts.includeForecast), "UNMATCHED_PLAN"] as const;
          const complete = active.every((layer) => row[layer].complete) && !unresolved.has(month);
          const total = active.reduce((sum, layer) => sum + row[layer].points, 0);
          return { level, demand: row, complete, total, capacity, gap: complete && capacity !== null ? total - capacity : null,
            mismatches: peopleByMonth.get(key)?.size ?? 0 };
        }),
      })),
      teams, planKeys, sources: safeSources, canManage, canRealize: canManage && actor.role === "ADMIN",
      people: canManage ? people : [],
      templateKeys: [...new Set([...policyByMonth.values()].flatMap((policy) => policy?.payload.onboardingTemplates.map((row) => "templateId" in row ? row.templateId : "legacy") ?? []))],
    } };
  };
  return "$transaction" in db ? db.$transaction(query, { timeout: 30_000 }) : query(db);
}
export type LevelsData = Extract<Awaited<ReturnType<typeof queryLevelDemand>>, { ok: true }>["value"];
