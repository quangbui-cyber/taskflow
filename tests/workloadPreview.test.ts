import assert from "node:assert/strict";
import test from "node:test";
import type { AllocationDay, WorkloadCalculationInput } from "../lib/workload/engine";
import { summarizePreviewChange, workloadPreviewHash } from "../lib/workload/preview";
import type { WorkloadPolicyPayload } from "../lib/workload/types";

test("the confirmation hash ignores object key order and changes with grants, versions, dates or selected changes", () => {
  const first = { selectedIds: ["a"], actor: ["lead", "team"], from: "2026-12-13", version: 4 };
  assert.equal(workloadPreviewHash(first), workloadPreviewHash({ version: 4, from: first.from,
    actor: first.actor, selectedIds: first.selectedIds }));
  for (const change of [{ selectedIds: ["b"] }, { actor: ["lead"] }, { version: 5 }, { from: "2026-12-14" }]) {
    assert.notEqual(workloadPreviewHash(first), workloadPreviewHash({ ...first, ...change }));
  }
});

test("the read-only comparison includes the same person's other programs and excludes unrelated people", () => {
  const policy = { monthlyPoints: [{ tier: "A", phase: "DELIVERY", sizingRole: "LEAD", intensity: "HEAVY", points: 30 }],
    actualCapacity: [], calendarVersionIds: [], hoursToPoints: null, staffing: { allowedLevels: [] }, onboardingTemplates: [],
  } satisfies WorkloadPolicyPayload;
  const row: AllocationDay = { on: "2026-11-30", programId: "program-a", participationId: "a", assigneeKey: "PERSON:same",
    userId: "same", requiredLevel: "AM", role: "LEAD", intensity: "HEAVY", phase: "DELIVERY", layer: "CONFIRMED",
    tier: "A", adjustmentFactor: 1, source: "TOTAL", policy };
  const other = { ...row, programId: "program-b", participationId: "b", adjustmentFactor: 2 };
  const unrelated = { ...row, programId: "program-c", participationId: "c", userId: "unrelated", assigneeKey: "PERSON:unrelated" };
  const before: WorkloadCalculationInput = { allocationDays: [row, other, unrelated], capacityDays: [], taskDays: [],
    templates: [], responsibilityDays: [] };
  const after = { ...before, allocationDays: [{ ...row, adjustmentFactor: 3 }, other, unrelated] };
  const result = summarizePreviewChange(before, after, ["same", "same"]);
  assert.deepEqual(result.comparison.map(({ userId, before, proposed }) =>
    [userId, before[0].load[0].knownPoints, proposed[0].load[0].knownPoints]), [["same", 3, 5]]);
});
