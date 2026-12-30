import assert from "node:assert/strict";
import test from "node:test";
import { workloadScopeTaskState } from "../lib/workload/scopes";
import { orderedSegments } from "../lib/workload/validation";

test("participation segments use inclusive bounds and require a reason for every nonstandard factor", () => {
  const first = { startsOn: "2026-12-01", endsOn: "2026-12-15", sizingRole: "LEAD", intensity: "MEDIUM",
    adjustmentFactor: 1, adjustmentReason: null } as const;
  const later = { ...first, startsOn: "2026-12-16", endsOn: "2026-12-31" };
  assert.deepEqual(orderedSegments([later, first], "2026-12-01"), [first, later]);
  assert.equal(orderedSegments([first, { ...later, startsOn: first.endsOn }], "2026-12-01"), null);
  assert.equal(orderedSegments([first], "2026-12-02"), null);
  assert.equal(orderedSegments([{ ...first, adjustmentFactor: 0.8 }], "2026-12-01"), null);
  assert.equal(orderedSegments([{ ...first, adjustmentFactor: 0 }], "2026-12-01"), null);
  assert.ok(orderedSegments([{ ...first, adjustmentFactor: 0.8, adjustmentReason: "Reduced scope" }], "2026-12-01"));
});

test("a scope with no task or unresolved source cannot be marked complete", () => {
  assert.equal(workloadScopeTaskState([]), "UNLINKED");
  assert.equal(workloadScopeTaskState([{ status: null }]), "OPEN");
  assert.equal(workloadScopeTaskState([{ status: "DONE" }, { status: "IN_PROGRESS" }]), "OPEN");
  assert.equal(workloadScopeTaskState([{ status: "DONE" }]), "DONE");
});
