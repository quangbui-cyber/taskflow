import assert from "node:assert/strict";
import test from "node:test";
import { toTaskPlanDTO, validatePlanRange } from "../lib/workload/taskPlan";

test("planning dates admit inclusive ranges, one day, and two nulls", () => {
  assert.equal(validatePlanRange("2026-11-18", "2026-11-20"), true);
  assert.equal(validatePlanRange("2024-02-29", "2024-02-29"), true);
  assert.equal(validatePlanRange(null, null), true);
});

test("planning dates reject partial pairs, inverted ranges, bad calendar dates, and timestamps", () => {
  assert.equal(validatePlanRange(null, "2026-11-20"), false);
  assert.equal(validatePlanRange("2026-11-18", null), false);
  assert.equal(validatePlanRange("2026-11-20", "2026-11-18"), false);
  assert.equal(validatePlanRange("2026-02-29", "2026-03-01"), false);
  assert.equal(validatePlanRange("2026-99-99", "2026-12-01"), false);
  assert.equal(validatePlanRange("2026-11-18T00:00:00Z", "2026-11-20"), false);
});

test("the DTO preserves the unscheduled default and separate commitment timestamp", () => {
  const dueDate = new Date("2026-11-19T09:15:00.000Z");
  const updatedAt = new Date("2026-11-12T08:00:00.001Z");
  assert.deepEqual(toTaskPlanDTO({
    id: "task-1", dueDate, updatedAt, plannedStartOn: null, plannedEndOn: null,
    timelineGroupId: null, planningVersion: 0,
  }, true), {
    taskId: "task-1", plannedStartOn: null, plannedEndOn: null, dueDate: dueDate.toISOString(),
    planningVersion: 0, groupId: null, canEditPlan: true, taskUpdatedAt: updatedAt.toISOString(),
    parentDatesMode: null, rollupStartOn: null, rollupEndOn: null,
  });
});
