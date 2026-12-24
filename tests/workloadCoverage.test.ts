import assert from "node:assert/strict";
import test from "node:test";
import { buildCoverageCells, evaluateCoverage, summarizeCoveragePeriods, type EffectiveTaskDay,
  type ResponsibilityDay, type WorkloadPersonDay } from "../lib/workload/coverage";
import { eachDay } from "../lib/workload/timelineDates";
import type { EffortTemplateCandidate } from "../lib/workload/templates";

const calendar = { versionId: "calendar", effectiveFrom: "2026-01-01", weekdays: [1, 2, 3, 4, 5], exceptions: [] };
const policy = {
  monthlyPoints: [], actualCapacity: [], calendarVersionIds: [calendar.versionId],
  hoursToPoints: 0.5, staffing: { allowedLevels: [] }, onboardingTemplates: [],
};
const lead = { userId: "lead", hasStaffHistory: true, role: "LEAD", intensity: "MEDIUM" } as const;
const coLead = { ...lead, userId: "co-lead" };
const reviewer = { ...lead, userId: "reviewer", role: "SUPERVISE" } as const;
const template = {
  id: "stage-rate", workTypeCode: "STAGE", role: "LEAD", intensity: "MEDIUM", tier: "ANY",
  programTypeCode: "GLOBAL", startsOn: "2026-01-01", endsOn: null, hoursPerWorkingDay: 2,
} satisfies EffortTemplateCandidate;
const day: EffectiveTaskDay = {
  taskId: "task", programId: "program", phase: "DELIVERY", on: "2026-11-30", tier: "A",
  programTypeCode: "EVENT", policy, provisional: false, scopeIds: ["scope"], planned: true,
  hasAppliedPlan: true, workTypeCode: "STAGE", executionParty: "COMPANY", status: "IN_PROGRESS",
  calendar, people: [lead],
};
function responsibility(person: WorkloadPersonDay, kind: ResponsibilityDay["kind"], on = day.on): ResponsibilityDay {
  return { ...day, id: kind + ":" + person.userId, scopeId: "scope", person, kind, on };
}
function measure(taskDays: EffectiveTaskDay[], responsibilityDays: ResponsibilityDay[],
  templates: EffortTemplateCandidate[] = [template]) {
  return evaluateCoverage(buildCoverageCells({ taskDays, responsibilityDays, templates }));
}

test("independent CAL-02/03 daily, week, and month oracles conserve per-person hours and points", () => {
  const taskDays = eachDay("2026-11-28", "2026-12-02").map((on) => ({ ...day, on, calendar: { ...calendar,
    exceptions: [{ date: "2026-12-02", working: false, label: "Fixture holiday" }],
  } }));
  const cells = buildCoverageCells({
    taskDays, templates: [template], responsibilityDays: taskDays.map(({ on }) => responsibility(lead, "EXECUTE", on)),
  });
  assert.deepEqual(summarizeCoveragePeriods(cells, "day").map(({ knownTotal }) => knownTotal.hours), [0, 0, 2, 2, 0]);
  assert.deepEqual(summarizeCoveragePeriods(cells, "month").map(({ knownTotal }) => knownTotal.points), [1, 1]);
  assert.deepEqual(summarizeCoveragePeriods(cells, "week").map(({ knownTotal }) => knownTotal.hours), [0, 4]);
  assert.deepEqual(evaluateCoverage(cells).completeTotal, { hours: 4, points: 2 });
  const extended = eachDay("2026-11-30", "2026-12-03").map((on) => ({ ...day, on }));
  assert.deepEqual(measure(extended, extended.map(({ on }) => responsibility(lead, "EXECUTE", on))).completeTotal,
    { hours: 8, points: 4 });
});

test("two tasks and independently credited co-leads leave uncovered supervision in the denominator", () => {
  const scoped = [responsibility(lead, "EXECUTE"), responsibility(coLead, "EXECUTE"), responsibility(reviewer, "REVIEW")];
  const result = measure([{ ...day, people: [lead, lead, coLead] }, { ...day, taskId: "task-2" }], scoped);
  assert.equal(result.status, "PARTIAL");
  assert.equal(result.numerator, 2);
  assert.equal(result.denominator, 3);
  assert.deepEqual(result.missingCategories, { MISSING_SCOPE_LINK: 1 });
  assert.deepEqual(result.knownTotal, { hours: 6, points: 3 });
  assert.equal(result.completeTotal, null);
  assert.equal(measure([], []).status, "UNCONFIGURED");
  assert.equal(measure([], scoped).numerator, 0);
});

test("unplaced, unclassified, missing conversion/calendar, and ambiguous rates remain incomplete", () => {
  const required = [responsibility(lead, "EXECUTE")];
  assert.equal(measure([{ ...day, planned: false }], required).missingCategories.MISSING_PLANNED_DATES, 1);
  assert.equal(measure([{ ...day, hasAppliedPlan: false }], required).missingCategories.MISSING_APPLIED_PLAN, 1);
  assert.equal(measure([{ ...day, scopeIds: [] }], []).missingCategories.MISSING_SCOPE_LINK, 1);
  assert.equal(measure([{ ...day, calendar: null }], required).completeTotal, null);
  const unconverted = measure([{ ...day, policy: null }], required);
  assert.deepEqual(unconverted.knownTotal, { hours: 2, points: 0 });
  assert.equal(unconverted.missingCategories.MISSING_CONVERSION, 1);
  assert.equal(measure([day], required, []).missingCategories.MISSING_TEMPLATE, 1);
  assert.equal(measure([day], required, [template, { ...template, id: "duplicate" }]).missingCategories.AMBIGUOUS_TEMPLATE, 1);
  assert.deepEqual(measure([day], required, [{ ...template, hoursPerWorkingDay: 0 }]).completeTotal, { hours: 0, points: 0 });
});

test("waiting is a measured execution zero, changes requested resumes the rate, and external supervision needs a configured rate", () => {
  const required = [responsibility(lead, "EXECUTE")];
  const waiting = buildCoverageCells({ taskDays: [{ ...day, status: "WAITING_APPROVAL", provisional: true }], templates: [template],
    responsibilityDays: required.map((row) => ({ ...row, provisional: true })),
  });
  assert.equal(waiting[0].efforts[0].zeroReason, "WAITING_APPROVAL");
  assert.equal(waiting[0].provisional, true);
  assert.deepEqual(evaluateCoverage(waiting).completeTotal, { hours: 0, points: 0 });
  assert.deepEqual(measure([{ ...day, status: "CHANGES_REQUESTED" }], required).completeTotal, { hours: 2, points: 1 });
  const external = { ...day, executionParty: "SUPPLIER", people: [lead, reviewer] } as const;
  const responsibilities = [...required, responsibility(lead, "COORDINATE"), responsibility(reviewer, "REVIEW")];
  const cells = buildCoverageCells({ taskDays: [external], responsibilityDays: responsibilities, templates: [template] });
  assert.deepEqual(cells.map(({ kind }) => kind), ["COORDINATE", "REVIEW"]);
  assert.equal(evaluateCoverage(cells).missingCategories.MISSING_TEMPLATE, 1);
  assert.equal(evaluateCoverage(cells).completeTotal, null);
  assert.deepEqual(measure([external], responsibilities, [template, { ...template, role: "SUPERVISE" }]).completeTotal,
    { hours: 4, points: 2 });
});
