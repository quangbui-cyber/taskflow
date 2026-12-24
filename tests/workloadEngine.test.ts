import assert from "node:assert/strict";
import test from "node:test";
import { calendarDaysInMonth } from "../lib/workload/calendar";
import { calculateWorkload, summarizeWorkload, type AllocationDay, type CapacityDay,
  type WorkloadCalculationInput } from "../lib/workload/engine";
import type { EffectiveTaskDay, ResponsibilityDay } from "../lib/workload/coverage";
import type { EffortTemplateCandidate } from "../lib/workload/templates";
import { eachDay } from "../lib/workload/timelineDates";
import type { WorkloadPolicyPayload } from "../lib/workload/types";

const policy = {
  monthlyPoints: [{ tier: "A", phase: "DELIVERY", sizingRole: "LEAD", intensity: "MEDIUM", points: 10 }],
  actualCapacity: [{ level: "AM", month: "2026-11", points: 20 }],
  calendarVersionIds: [], hoursToPoints: 1.5, staffing: { allowedLevels: [] }, onboardingTemplates: [],
} satisfies WorkloadPolicyPayload;
const owner = { userId: "lead", role: "LEAD", intensity: "MEDIUM", hasStaffHistory: true } as const;
const template = { id: "work", programTypeCode: "GLOBAL", tier: "ANY", role: "LEAD", intensity: "MEDIUM",
  workTypeCode: "STAGE", startsOn: "2025-01-01", endsOn: null, hoursPerWorkingDay: 2 } satisfies EffortTemplateCandidate;
const task = {
  programId: "program", taskId: "task", phase: "DELIVERY", on: "2026-11-30", tier: "A", programTypeCode: "EVENT",
  scopeIds: ["scope"], planned: true, hasAppliedPlan: true, workTypeCode: "STAGE", executionParty: "COMPANY",
  status: "IN_PROGRESS", calendar: { versionId: "weekdays", effectiveFrom: "2025-01-01", weekdays: [1, 2, 3, 4, 5], exceptions: [] },
  policy, provisional: false, people: [owner],
} satisfies EffectiveTaskDay;
const allocation = {
  on: task.on, programId: task.programId, participationId: "primary", phase: task.phase, layer: "CONFIRMED",
  tier: task.tier, assigneeKey: "PERSON:lead", userId: "lead", requiredLevel: "AD", role: owner.role,
  intensity: owner.intensity, adjustmentFactor: 1, source: "TOTAL", policy,
} satisfies AllocationDay;
const capacity = { on: task.on, userId: "lead", level: "AM", policy } satisfies CapacityDay;
const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} differs from ${expected}`);

function evaluate(input: Partial<WorkloadCalculationInput>) {
  return calculateWorkload({ taskDays: [], responsibilityDays: [], templates: [template],
    allocationDays: [], capacityDays: [], ...input });
}
function responsibility(on: string, kind: ResponsibilityDay["kind"] = "EXECUTE"): ResponsibilityDay {
  return { ...task, id: "responsibility", scopeId: "scope", person: owner, on, kind };
}
function taskWindow(from: string, to: string, fields: Partial<EffectiveTaskDay> = {}) {
  const dates = eachDay(from, to);
  return { taskDays: dates.map((on) => ({ ...task, ...fields, on })),
    allocationDays: dates.map((on): AllocationDay => ({ ...allocation, source: "TASK", on })),
    responsibilityDays: dates.map((on) => responsibility(on)) };
}

test("CAL-01 uses calendar days in 28, 29, 30 and 31 day months and preserves both co-leads", () => {
  const dates = eachDay("2026-11-16", "2026-11-30");
  const allocationDays = dates.flatMap((on) => [
    { ...allocation, on },
    { ...allocation, on, userId: "co-lead", assigneeKey: "PERSON:co-lead", participationId: "co-lead" },
  ]);
  const result = evaluate({ allocationDays, taskDays: [{ ...task, calendar: null }] });
  assert.deepEqual([calendarDaysInMonth("2026-02-14"), calendarDaysInMonth("2028-02-14"),
    calendarDaysInMonth("2026-11-01"), calendarDaysInMonth("2026-12-01")], [28, 29, 30, 31]);
  close(result.daily.filter((row) => row.userId === "lead").reduce((sum, row) => sum + row.points, 0), 5);
  close(summarizeWorkload(result, "month")[0].load[0].knownPoints, 10);
  for (const [on, expected] of [["2026-02-28", 10 / 28], ["2028-02-29", 10 / 29], ["2026-12-01", 10 / 31]] as const) {
    close(evaluate({ allocationDays: [{ ...allocation, on }] }).daily[0].points, expected);
  }
});

test("CAL-02 and CAL-03 convert once and conserve the same daily vector across weeks and months", () => {
  const result = evaluate(taskWindow("2026-11-30", "2026-12-01", { people: [owner, owner] }));
  assert.deepEqual(result.daily.map(({ hours, points, source }) => ({ hours, points, source })), [
    { hours: 2, points: 3, source: "TASK" }, { hours: 2, points: 3, source: "TASK" },
  ]);
  assert.deepEqual(summarizeWorkload(result, "month").map(({ load }) => [load[0].hours, load[0].knownPoints]), [[2, 3], [2, 3]]);
  assert.deepEqual(summarizeWorkload(result, "week").map(({ load }) => [load[0].hours, load[0].knownPoints]), [[4, 6]]);
  const longer = evaluate(taskWindow("2026-11-30", "2026-12-03"));
  assert.equal(summarizeWorkload(longer, "week")[0].load[0].hours, 8);
  const nonWorking = evaluate(taskWindow("2026-11-28", "2026-11-29"));
  assert.deepEqual(nonWorking.warnings, [{ taskId: task.taskId, code: "NON_WORKING_PLAN" }]);
  assert.equal(nonWorking.daily[0].hours, 0);
  const unknown = evaluate({ ...taskWindow("2026-11-28", "2026-11-29"), templates: [] });
  assert.equal(unknown.daily[0].hours, null);
  assert.equal(unknown.daily[0].completePoints, null);
  assert.deepEqual(unknown.warnings, []);
});

test("TASK stays TASK with unknown inputs and capacity distinguishes zero from unknown", () => {
  const input = taskWindow(task.on, task.on);
  const unknown = evaluate({ ...input, templates: [], capacityDays: [capacity] });
  assert.equal(unknown.daily[0].source, "TASK");
  assert.equal(unknown.daily[0].completePoints, null);
  assert.deepEqual(unknown.daily[0].missing, ["MISSING_TEMPLATE"]);
  assert.equal(summarizeWorkload(unknown, "day")[0].utilization, null);

  const total = evaluate({ allocationDays: [allocation], capacityDays: [capacity] });
  const daily = summarizeWorkload(total, "day")[0];
  close(daily.capacityPoints!, 20 / 30);
  assert.equal(daily.utilization, 0.5);
  const zero = evaluate({ allocationDays: [allocation], capacityDays: [{ ...capacity, override: 0 }] });
  assert.equal(summarizeWorkload(zero, "day")[0].capacityPoints, 0);
  assert.equal(summarizeWorkload(zero, "day")[0].utilization, null);
  const absent = evaluate({ allocationDays: [allocation], capacityDays: [{ ...capacity, override: null }] });
  assert.equal(summarizeWorkload(absent, "day")[0].capacityPoints, null);
  assert.equal(absent.daily[0].requiredLevel, "AD");
  assert.equal(absent.capacities[0].level, "AM");
});

test("Bidding and forecast points stay separate and a proposed revision adds no official load", () => {
  const result = evaluate({ allocationDays: [
    allocation, { ...allocation, programId: "bid", layer: "BIDDING" },
    { ...allocation, programId: "future", layer: "FORECAST" },
  ], capacityDays: [capacity], forecastTaskDays: [{ ...task, revisionId: "forecast", label: "PLANNED_NOT_APPLIED" }] });
  const [row] = summarizeWorkload(result, "day");
  assert.deepEqual(row.load.map(({ layer }) => layer), ["CONFIRMED", "BIDDING", "FORECAST"]);
  for (const layer of row.load) close(layer.knownPoints, 10 / 30);
  assert.equal(row.utilization, 1);
  assert.equal(result.forecastTaskDays[0].revisionId, "forecast");
});

test("external plans never emit execution hours and missing coordination keeps the task incomplete", () => {
  const short = taskWindow("2026-11-30", "2026-12-01", { executionParty: "SUPPLIER" });
  const extended = taskWindow("2026-11-30", "2026-12-03", { executionParty: "SUPPLIER" });
  const withCoordination = { ...short, responsibilityDays: short.taskDays.map(({ on }) => responsibility(on, "COORDINATE")) };
  assert.ok(calculateWorkload({ ...extended, templates: [template], capacityDays: [] }).coverageCells
    .every(({ kind, efforts }) => kind !== "EXECUTE" && efforts.length === 0));
  assert.deepEqual(evaluate(withCoordination).daily.map(({ hours }) => hours), [2, 2]);
  assert.ok(evaluate({ ...withCoordination, templates: [] }).daily.every(({ hours, completePoints }) =>
    hours === null && completePoints === null));
});
