import assert from "node:assert/strict";
import test from "node:test";
import { validateWorkloadPolicy } from "../lib/workload/settings";
import { resolveEffortTemplate, type EffortTemplateCandidate } from "../lib/workload/templates";
import type { WorkloadPolicyPayload } from "../lib/workload/types";

test("policy distinguishes unknown values from explicit zero and validates ordered effort levels", () => {
  const policy: WorkloadPolicyPayload = {
    monthlyPoints: [
      { tier: "A", phase: "DELIVERY", sizingRole: "LEAD", intensity: "LIGHT", points: 0 },
      { tier: "A", phase: "DELIVERY", sizingRole: "LEAD", intensity: "MEDIUM", points: null },
      { tier: "A", phase: "DELIVERY", sizingRole: "LEAD", intensity: "HEAVY", points: 8 },
    ],
    actualCapacity: [{ level: "AE", month: "2026-12", points: 0 }],
    calendarVersionIds: [],
    hoursToPoints: null,
    staffing: { allowedLevels: ["AE"] },
    onboardingTemplates: [{ templateId: "onboarding", level: "AE", monthOffset: 0, expectedCapacity: null }],
  };
  assert.equal(validateWorkloadPolicy(policy), true);
  assert.equal(validateWorkloadPolicy({ ...policy, hoursToPoints: 0 }), true);
  assert.equal(validateWorkloadPolicy({ ...policy, hoursToPoints: Infinity }), false);
  assert.equal(validateWorkloadPolicy({ ...policy, hoursToPoints: -0.01 }), false);
  assert.equal(validateWorkloadPolicy({ ...policy, actualCapacity: [...policy.actualCapacity, ...policy.actualCapacity] }), false);
  assert.equal(validateWorkloadPolicy({ ...policy, actualCapacity: [{ level: "AE", month: "2026-13", points: 0 }] }), false);
  assert.equal(validateWorkloadPolicy({ ...policy, monthlyPoints: policy.monthlyPoints.map((row, index) =>
    index === 0 ? { ...row, points: 9 } : row) }), false);
  assert.equal(validateWorkloadPolicy({ ...policy, onboardingTemplates: [{ level: "AE", capacity: 0, monthOffset: 0 }] }), true);
  assert.equal(validateWorkloadPolicy({ ...policy, onboardingTemplates: [{ level: "AE", capacity: 0, monthOffset: -1 }] }), false);
});

test("effort lookup uses effective dates and precedence without falling past ambiguity or an unset rate", () => {
  const key = { programTypeCode: "EVENT", tier: "A", workTypeCode: "STAGE", role: "LEAD", intensity: "MEDIUM" } as const;
  const exact: EffortTemplateCandidate = { ...key, id: "exact", startsOn: "2026-12-01", endsOn: "2026-12-20", hoursPerWorkingDay: 0 };
  const any = { ...exact, tier: "ANY", id: "any", endsOn: null, hoursPerWorkingDay: 2 };
  const global = { ...any, programTypeCode: "GLOBAL", id: "global", startsOn: "2026-11-01", hoursPerWorkingDay: 3 };
  const rows = [global, any, exact];
  assert.deepEqual(resolveEffortTemplate(rows, key, "2026-12-01"), { status: "MATCHED", templateId: "exact", hoursPerWorkingDay: 0 });
  assert.deepEqual(resolveEffortTemplate(rows, key, "2026-12-21"), { status: "MATCHED", templateId: "any", hoursPerWorkingDay: 2 });
  assert.deepEqual(resolveEffortTemplate(rows, key, "2026-11-30"), { status: "MATCHED", templateId: "global", hoursPerWorkingDay: 3 });
  assert.deepEqual(resolveEffortTemplate([...rows, { ...exact, id: "competing" }], key, "2026-12-20"), { status: "AMBIGUOUS_TEMPLATE" });
  assert.deepEqual(resolveEffortTemplate([global, { ...exact, hoursPerWorkingDay: null }], key, "2026-12-20"), { status: "MISSING_RATE" });
  assert.deepEqual(resolveEffortTemplate(rows, { ...key, intensity: "HEAVY" }, "2026-12-20"), { status: "MISSING_TEMPLATE" });
  assert.deepEqual(resolveEffortTemplate(rows, key, "2026-12-20", { templateId: "global", reason: "Exception" }),
    { status: "MATCHED", templateId: "global", hoursPerWorkingDay: 3 });
  assert.deepEqual(resolveEffortTemplate(rows, key, "2026-12-20", { templateId: "global", reason: " " }), { status: "MISSING_TEMPLATE" });
});
