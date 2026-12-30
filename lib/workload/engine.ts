import { pointsForCalendarDay, workloadPeriodStart, type WorkloadPeriod } from "./calendar";
import { buildCoverageCells, evaluateCoverage, type CoverageCell, type CoverageMissing, type EffectiveTaskDay,
  type ResponsibilityDay } from "./coverage";
import type { EffortTemplateCandidate } from "./templates";
import type { WorkloadAccountingSource, WorkloadIntensity, WorkloadJobLevel, WorkloadLoadLayer,
  WorkloadPhase, WorkloadPolicyPayload, WorkloadRole } from "./types";

export type AllocationDay = {
  on: string;
  programId: string;
  participationId: string;
  phase: WorkloadPhase;
  layer: WorkloadLoadLayer;
  tier: string | null;
  assigneeKey: string;
  userId: string | null;
  requiredLevel: WorkloadJobLevel;
  role: WorkloadRole | null;
  intensity: WorkloadIntensity | null;
  adjustmentFactor: number;
  source: WorkloadAccountingSource | null;
  policy: WorkloadPolicyPayload | null;
};
export type CapacityDay = {
  on: string;
  userId: string;
  level: WorkloadJobLevel | null;
  override?: number | null;
  policy: WorkloadPolicyPayload | null;
};

export type WorkloadCalculationInput = {
  taskDays: readonly EffectiveTaskDay[];
  responsibilityDays: readonly ResponsibilityDay[];
  templates: readonly EffortTemplateCandidate[];
  allocationDays: readonly AllocationDay[];
  capacityDays: readonly CapacityDay[];
  forecastTaskDays?: readonly (EffectiveTaskDay & { label: "PLANNED_NOT_APPLIED"; revisionId: string })[];
};

type AllocationMissing = CoverageMissing | "MISSING_ACCOUNTING_SOURCE" | "MISSING_MONTHLY_POINTS" | "MISSING_TASK_COVERAGE";
export type WorkloadDailyRow = Omit<AllocationDay, "policy" | "adjustmentFactor" | "intensity" | "tier"> & {
  points: number;
  completePoints: number | null;
  hours: number | null;
  missing: readonly AllocationMissing[];
  taskIds: readonly string[];
};
const layers: readonly WorkloadLoadLayer[] = ["CONFIRMED", "BIDDING", "FORECAST"];
const programDay = ({ programId, phase, on }: Pick<CoverageCell, "programId" | "phase" | "on">) =>
  JSON.stringify([programId, phase, on]);
const programPersonDay = (row: Pick<CoverageCell, "programId" | "phase" | "on" | "userId">) =>
  JSON.stringify([programDay(row), row.userId]);

function calculateRow(day: AllocationDay, cells: readonly CoverageCell[]): WorkloadDailyRow {
  const { policy, tier, intensity, adjustmentFactor, ...identity } = day;
  const empty = { ...identity, points: 0, completePoints: null, hours: null, taskIds: [] };
  if (day.source === null) return { ...empty, missing: ["MISSING_ACCOUNTING_SOURCE"] };
  if (day.source === "TOTAL") {
    const monthly = policy?.monthlyPoints.find((row) => row.tier === tier && row.phase === day.phase &&
      row.sizingRole === day.role && row.intensity === intensity)?.points;
    if (monthly == null) return { ...empty, missing: ["MISSING_MONTHLY_POINTS"] };
    const points = pointsForCalendarDay(monthly * adjustmentFactor, day.on);
    return { ...empty, points, completePoints: points, missing: [] };
  }

  const coverage = evaluateCoverage(cells);
  const missing = Object.keys(coverage.missingCategories) as CoverageMissing[];
  return {
    ...identity, points: coverage.knownTotal.points, completePoints: coverage.completeTotal?.points ?? null,
    hours: cells.some(({ efforts }) => efforts.length) ? coverage.knownTotal.hours : null,
    taskIds: [...new Set(cells.flatMap(({ taskIds }) => taskIds))],
    missing: cells.length ? missing : ["MISSING_TASK_COVERAGE"],
  };
}

function dailyCapacity(row: CapacityDay) {
  if (!row.level) return { on: row.on, userId: row.userId, level: null, points: null };
  const month = row.on.slice(0, 7);
  const monthly = row.override === undefined
    ? row.policy?.actualCapacity.find(({ level, month: key }) => level === row.level && month === key)?.points : row.override;
  return { on: row.on, userId: row.userId, level: row.level, points: monthly == null ? null : pointsForCalendarDay(monthly, row.on) };
}

/** Calculate from a fixed collection of effective dates and configuration. No DB or clock reads. */
export function calculateWorkload(input: WorkloadCalculationInput) {
  const cells = buildCoverageCells(input);
  const cellsByPersonDay = Map.groupBy(cells, programPersonDay);
  const unassignedByDay = Map.groupBy(cells.filter(({ userId }) => !userId), programDay);
  const daily = input.allocationDays.map((day) => {
    const own = cellsByPersonDay.get(programPersonDay(day)) ?? [];
    const unassigned = day.userId ? unassignedByDay.get(programDay(day)) ?? [] : [];
    return calculateRow(day, [...own, ...unassigned]);
  });
  const capacities = input.capacityDays.map(dailyCapacity);
  const scheduled = Map.groupBy(input.taskDays.filter(({ planned }) => planned), ({ taskId }) => taskId);
  const effortsByTask = Map.groupBy(cells.flatMap(({ efforts }) => [...efforts]), ({ taskId }) => taskId);
  const nonWorkingTaskIds = [...scheduled].flatMap(([id, days]) => {
    const efforts = effortsByTask.get(id) ?? [];
    return efforts.length >= days.length && days.every(({ calendar }) => calendar !== null) &&
      efforts.every(({ zeroReason }) => zeroReason === "NON_WORKING_DAY") ? [id] : [];
  });
  return {
    daily, capacities, coverage: evaluateCoverage(cells), coverageCells: cells,
    warnings: nonWorkingTaskIds.map((taskId) => ({ taskId, code: "NON_WORKING_PLAN" as const })),
    forecastTaskDays: input.forecastTaskDays ?? [],
  };
}

export type WorkloadResult = ReturnType<typeof calculateWorkload>;

export function summarizeWorkload(result: WorkloadResult, period: WorkloadPeriod) {
  const time = ({ on }: { on: string }) => workloadPeriodStart(on, period);
  const allocations = Map.groupBy(result.daily, time);
  const capacities = Map.groupBy(result.capacities, time);
  const periods = [...new Set([...allocations.keys(), ...capacities.keys()])].sort();
  return periods.map((on) => {
    const rows = allocations.get(on) ?? [];
    const supply = capacities.get(on) ?? [];
    const load = layers.map((layer) => {
      const selected = rows.filter((row) => row.layer === layer);
      const knownPoints = selected.reduce((sum, row) => sum + row.points, 0);
      const hours = selected.reduce((sum, row) => sum + (row.hours ?? 0), 0);
      return { layer, knownPoints, completePoints: selected.every((row) => row.completePoints !== null) ? knownPoints : null, hours };
    });
    const capacityPoints = supply.length && supply.every(({ points }) => points !== null)
      ? supply.reduce((sum, row) => sum + row.points!, 0) : null;
    const actual = load.filter(({ layer }) => layer !== "FORECAST");
    const utilization = capacityPoints !== null && capacityPoints > 0 && actual.every(({ completePoints }) => completePoints !== null)
      ? actual.reduce((sum, row) => sum + row.knownPoints, 0) / capacityPoints : null;
    return { on, load, capacityPoints, utilization };
  });
}
