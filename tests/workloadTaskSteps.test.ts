import assert from "node:assert/strict";
import test from "node:test";
import {
  canAddSubtask, nextSortOrder, shellFromAfterAdd, shellFromAfterRemove, stepAnchorDate,
  stepDueDate, stepEffectiveOn, summarizeSteps,
} from "../lib/workload/taskSteps";

test("step dates use the planned end first and share template calendar rules", () => {
  const friday = "2026-12-11";
  const calendar = { versionId: "test", effectiveFrom: friday, weekdays: [1, 2, 3, 4, 5], exceptions: [] };
  assert.equal(stepAnchorDate(friday, "2026-12-15"), friday);
  assert.equal(stepAnchorDate(null, friday), friday);
  assert.equal(stepAnchorDate(null, null), null);
  assert.equal(stepDueDate(friday, 1, calendar), friday);
  assert.equal(stepDueDate("2026-12-14", -1, calendar), friday);
  assert.equal(stepDueDate("2026-12-12", 0, calendar), "2026-12-12");
  assert.equal(stepDueDate(friday, null, calendar), null);
  assert.equal(stepDueDate(null, 2, calendar), null);
});

test("native top-level tasks accept steps and cancelled steps do not count", () => {
  const native = { parentTaskId: null, opportunityId: null, clientId: null };
  assert.equal(canAddSubtask(native), true);
  for (const key of Object.keys(native)) assert.equal(canAddSubtask({ ...native, [key]: "id" }), false);
  assert.deepEqual(summarizeSteps("task", []), { taskId: "task", done: 0, total: 0 });
  const steps = ["DONE", "DONE", "CANCELLED", "IN_PROGRESS"].map((status) => ({ status }));
  assert.deepEqual(summarizeSteps("task", steps), { taskId: "task", done: 2, total: 3 });
  assert.equal(nextSortOrder([]), 0);
  assert.equal(nextSortOrder([{ sortOrder: 7 }, { sortOrder: 2 }]), 8);
});

test("effective day respects the revision, unlocked period and audit floors", () => {
  const today = "2026-12-20";
  const start = "2026-10-10";
  const floors = { previousRevisionValidFrom: null, firstUnlockedDay: null, lastStepEventOn: null };
  const success = (effectiveOn: string) => ({ ok: true, effectiveOn });
  assert.deepEqual(stepEffectiveOn(today, "2026-12-21", floors), success(today));
  assert.deepEqual(stepEffectiveOn(today, start, floors), success(start));
  assert.deepEqual(stepEffectiveOn(today, start, { ...floors, firstUnlockedDay: "2026-12-01" }), success("2026-12-01"));
  assert.deepEqual(stepEffectiveOn(today, start, { ...floors, firstUnlockedDay: "2027-01-01" }), { ok: false, code: "PERIOD_LOCKED" });
  assert.deepEqual(stepEffectiveOn(today, start, { ...floors, previousRevisionValidFrom: "2026-10-17" }), success("2026-10-17"));
  assert.deepEqual(stepEffectiveOn(today, start, { ...floors, lastStepEventOn: "2026-10-18" }), success("2026-10-18"));
});

test("shell dates move earlier on add and clear when the last scheduled step is removed", () => {
  const date = "2026-12-10";
  const earlier = "2026-12-08";
  const scheduled = { status: "IN_PROGRESS", plannedStartOn: date, plannedEndOn: date };
  assert.equal(shellFromAfterAdd(null, date), date);
  assert.equal(shellFromAfterAdd(earlier, date), earlier);
  assert.equal(shellFromAfterAdd(date, earlier), earlier);
  assert.equal(shellFromAfterRemove(date, [scheduled]), date);
  assert.equal(shellFromAfterRemove(date, [{ ...scheduled, plannedStartOn: null, plannedEndOn: null }]), null);
  assert.equal(shellFromAfterRemove(date, [{ ...scheduled, status: "CANCELLED" }]), null);
  assert.equal(shellFromAfterRemove(date, []), null);
});
