import type { TaskExecutionParty } from "@prisma/client";
import { isWorkingDay, startOfMonth, startOfWeek } from "./timelineDates";
import { resolveEffortTemplate, type EffortTemplateCandidate } from "./templates";
import type { WorkCalendarDTO } from "./stageAContract";
import type {
  WorkloadIntensity, WorkloadPhase, WorkloadPolicyPayload, WorkloadResponsibilityKind, WorkloadRole,
} from "./types";

export type CoverageMissing =
  | "MISSING_APPLIED_PLAN" | "MISSING_PLANNED_DATES" | "MISSING_PERSON" | "MISSING_PERSON_HISTORY"
  | "MISSING_ROLE" | "MISSING_SCOPE_LINK" | "MISSING_WORK_TYPE" | "MISSING_CALENDAR" | "MISSING_CONVERSION"
  | "MISSING_TEMPLATE" | "AMBIGUOUS_TEMPLATE" | "MISSING_RATE";

export type WorkloadPersonDay = {
  userId: string | null;
  hasStaffHistory: boolean;
  role: WorkloadRole | null;
  intensity: WorkloadIntensity | null;
  templateOverride?: { templateId: string; reason: string | null };
  overrideRate?: number;
};
type CoverageDay = {
  programId: string;
  phase: WorkloadPhase;
  on: string;
  tier: string | null;
  programTypeCode: string | null;
  policy: WorkloadPolicyPayload | null;
  provisional: boolean;
  lockedAt?: Date;
};
export type EffectiveTaskDay = CoverageDay & {
  taskId: string;
  scopeIds: readonly string[];
  planned: boolean;
  hasAppliedPlan: boolean;
  workTypeCode: string | null;
  executionParty: TaskExecutionParty;
  status: string | null;
  calendar: WorkCalendarDTO | null;
  people: readonly WorkloadPersonDay[];
};
export type ResponsibilityDay = CoverageDay & {
  id: string;
  scopeId: string;
  kind: WorkloadResponsibilityKind;
  person: WorkloadPersonDay;
};

export type CoverageCell = {
  key: string;
  programId: string;
  phase: WorkloadPhase;
  on: string;
  userId: string | null;
  kind: WorkloadResponsibilityKind;
  responsibilityId: string | null;
  taskIds: readonly string[];
  provisional: boolean;
  missing: readonly CoverageMissing[];
  efforts: readonly { key: string; taskId: string; hours: number; points: number | null; zeroReason: "WAITING_APPROVAL" | "NON_WORKING_DAY" | null }[];
};

function participationProblems(person: WorkloadPersonDay): CoverageMissing[] {
  if (!person.userId) return ["MISSING_PERSON"];
  return [
    ...(!person.hasStaffHistory ? ["MISSING_PERSON_HISTORY" as const] : []),
    ...(!person.role ? ["MISSING_ROLE" as const] : []),
  ];
}

function taskEffort(
  task: EffectiveTaskDay, person: WorkloadPersonDay, kind: WorkloadResponsibilityKind,
  templates: readonly EffortTemplateCandidate[],
) {
  const missing = new Set<CoverageMissing>(participationProblems(person));
  if (!task.hasAppliedPlan) missing.add("MISSING_APPLIED_PLAN");
  else if (!task.planned) missing.add("MISSING_PLANNED_DATES");
  const working = isWorkingDay(task.calendar, task.on);
  if (working === null) missing.add("MISSING_CALENDAR");
  const conversion = task.policy?.hoursToPoints;
  if (conversion == null || !Number.isFinite(conversion) || conversion <= 0) missing.add("MISSING_CONVERSION");

  const defaults = task.policy?.programDefaults;
  const configured = defaults?.find((row) => row.programTypeCode === task.programTypeCode && row.tier === task.tier)
    ?? defaults?.find((row) => row.programTypeCode === task.programTypeCode && row.tier === "ANY")
    ?? defaults?.find((row) => row.programTypeCode === "GLOBAL" && row.tier === "ANY");
  const workTypeCode = task.workTypeCode ?? configured?.workTypeCode ?? task.policy?.defaultWorkTypeCode;
  const intensity = person.intensity ?? (person.role && (configured?.intensityByRole[person.role]
    ?? task.policy?.defaultIntensityByRole?.[person.role]));
  const zeroReason: CoverageCell["efforts"][number]["zeroReason"] = kind === "EXECUTE" && task.status === "WAITING_APPROVAL" ? "WAITING_APPROVAL"
    : working === false ? "NON_WORKING_DAY" : null;
  const blocked = !task.hasAppliedPlan || !task.planned || working === null || !person.userId || !person.hasStaffHistory;
  let hours: number | null = null;
  if (zeroReason === "WAITING_APPROVAL") {
    if (!blocked) hours = 0;
  } else {
    if (!workTypeCode) missing.add("MISSING_WORK_TYPE");
    if (person.role && workTypeCode && !intensity) missing.add("MISSING_TEMPLATE");
    if (person.role && workTypeCode && intensity) {
      const { lockedAt } = task;
      const candidates = lockedAt ? templates.filter(({ publishedAt }) => !publishedAt || publishedAt <= lockedAt) : templates;
      const rate = person.overrideRate === undefined
        ? resolveEffortTemplate(candidates, {
          programTypeCode: task.programTypeCode ?? "GLOBAL", tier: task.tier ?? "ANY",
          role: person.role, intensity, workTypeCode,
        }, task.on, person.templateOverride)
        : { status: "MATCHED" as const, hoursPerWorkingDay: person.overrideRate };
      if (rate.status !== "MATCHED") missing.add(rate.status);
      else if (!blocked) hours = working ? rate.hoursPerWorkingDay : 0;
    }
  }
  const effort = hours === null ? null : {
    key: JSON.stringify([task.programId, task.phase, task.on, task.taskId, person.userId]),
    taskId: task.taskId,
    hours,
    points: missing.has("MISSING_CONVERSION") ? null : hours * conversion!,
    zeroReason,
  };
  return { missing, effort };
}

function dayKey(day: CoverageDay) {
  return JSON.stringify([day.programId, day.phase, day.on]);
}

export function buildCoverageCells(input: {
  taskDays: readonly EffectiveTaskDay[];
  responsibilityDays: readonly ResponsibilityDay[];
  templates: readonly EffortTemplateCandidate[];
}): CoverageCell[] {
  const tasksByDay = Map.groupBy(input.taskDays, dayKey);
  const covered = new Set<string>();
  const cells: CoverageCell[] = [];
  const participationKey = (task: EffectiveTaskDay, userId: string | null) =>
    JSON.stringify([dayKey(task), task.taskId, userId]);

  for (const required of input.responsibilityDays) {
    const scopedTasks = (tasksByDay.get(dayKey(required)) ?? []).filter((task) => task.scopeIds.includes(required.scopeId));
    const missing = new Set(participationProblems(required.person));
    const efforts: CoverageCell["efforts"][number][] = [];
    const taskIds = [];
    for (const task of scopedTasks) {
      const person = task.people.find((item) => item.userId !== null && item.userId === required.person.userId);
      if (!person || (task.executionParty !== "COMPANY" && required.kind === "EXECUTE")) continue;
      covered.add(participationKey(task, person.userId));
      taskIds.push(task.taskId);
      const effortPerson = required.kind === "EXECUTE" ? { ...required.person, ...person }
        : { ...person, role: required.person.role, intensity: required.person.intensity };
      const evaluated = taskEffort(task, effortPerson, required.kind, input.templates);
      for (const reason of evaluated.missing) missing.add(reason);
      if (evaluated.effort) efforts.push(evaluated.effort);
    }
    if (!taskIds.length) {
      if (required.kind === "EXECUTE" && scopedTasks.some((task) => task.executionParty !== "COMPANY" &&
        task.people.some((person) => person.userId === required.person.userId && person.userId !== null))) continue;
      missing.add("MISSING_SCOPE_LINK");
    }
    cells.push({
      key: JSON.stringify([dayKey(required), required.id]), programId: required.programId,
      phase: required.phase, on: required.on, userId: required.person.userId, kind: required.kind,
      responsibilityId: required.id, taskIds, provisional: required.provisional, missing: [...missing], efforts,
    });
  }

  for (const task of input.taskDays) {
    const unique = new Map(task.people.map((person) => [person.userId, person]));
    if (!unique.size) unique.set(null, { userId: null, role: null, intensity: null, hasStaffHistory: false });
    for (const person of unique.values()) {
      const key = participationKey(task, person.userId);
      if (covered.has(key)) continue;
      const kind = task.executionParty === "COMPANY" ? "EXECUTE" : "COORDINATE";
      const effortPerson = kind === "EXECUTE" ? person : { ...person, role: null };
      const evaluated = taskEffort(task, effortPerson, kind, input.templates);
      evaluated.missing.add("MISSING_SCOPE_LINK");
      cells.push({
        key, programId: task.programId, phase: task.phase, on: task.on, userId: person.userId, kind,
        responsibilityId: null, taskIds: [task.taskId], provisional: task.provisional,
        missing: [...evaluated.missing], efforts: evaluated.effort ? [evaluated.effort] : [],
      });
    }
  }
  return cells;
}

export function evaluateCoverage(cells: readonly CoverageCell[]) {
  const missingCategories: Partial<Record<CoverageMissing, number>> = {};
  const effortByKey = new Map<string, CoverageCell["efforts"][number]>();
  let numerator = 0;
  for (const cell of cells) {
    if (!cell.missing.length) numerator++;
    for (const reason of cell.missing) missingCategories[reason] = (missingCategories[reason] ?? 0) + 1;
    for (const effort of cell.efforts) {
      const existing = effortByKey.get(effort.key);
      // A Task/person/day is one effort, even if it explains several responsibilities.
      if (!existing || effort.hours > existing.hours) effortByKey.set(effort.key, effort);
    }
  }
  const denominator = cells.length;
  const status = !denominator ? "UNCONFIGURED" : numerator === denominator ? "COMPLETE" : "PARTIAL";
  const efforts = [...effortByKey.values()];
  const knownTotal = {
    hours: efforts.reduce((sum, effort) => sum + effort.hours, 0),
    points: efforts.reduce((sum, effort) => sum + (effort.points ?? 0), 0),
  };
  return { status, numerator, denominator, missingCategories, knownTotal, completeTotal: status === "COMPLETE" ? knownTotal : null };
}

export function summarizeCoveragePeriods(cells: readonly CoverageCell[], unit: "day" | "week" | "month") {
  return [...Map.groupBy(cells, ({ on }) => unit === "month" ? startOfMonth(on) : unit === "week" ? startOfWeek(on) : on)]
    .map(([on, period]) => ({ on, ...evaluateCoverage(period) }))
    .sort((a, b) => a.on.localeCompare(b.on));
}

export function estimateTaskEffort(input: Parameters<typeof buildCoverageCells>[0], taskId: string) {
  const cells = buildCoverageCells({ ...input, taskDays: input.taskDays.filter((row) => row.taskId === taskId) })
    .filter(({ taskIds }) => taskIds.includes(taskId));
  const result = evaluateCoverage(cells);
  return cells.some(({ efforts }) => efforts.length) ? { ...result.knownTotal, complete: result.status === "COMPLETE" } : null;
}
