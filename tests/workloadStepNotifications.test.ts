import assert from "node:assert/strict";
import test from "node:test";
import { stepAssignedRecipient, stepLateRecipient, stepsDoneRecipient } from "../lib/workload/stepNotifications";

const parent = { id: "parent", status: "IN_PROGRESS", assigneeId: "lead" };
const step = { id: "step", status: "IN_PROGRESS", assigneeId: "staff", dueDate: new Date("2026-12-04T20:00:00.000Z") };

test("notify only the assigned step PIC, excluding the current actor", () => {
  assert.equal(stepAssignedRecipient("staff", "actor"), "staff");
  assert.equal(stepAssignedRecipient("staff", "staff"), null);
  assert.equal(stepAssignedRecipient(null, "actor"), null);
});

test("notify the parent only when all live steps finish", () => {
  const done = { status: "DONE" };
  const canceled = { status: "CANCELLED" };
  assert.deepEqual(stepsDoneRecipient(parent, [done, canceled], "2026-12-23"),
    { userId: "lead", dedupeKey: "steps-done:parent:2026-12-23" });
  for (const steps of [[], [canceled], [done, step]]) assert.equal(stepsDoneRecipient(parent, steps, "2026-12-23"), null);
  assert.equal(stepsDoneRecipient({ ...parent, status: "DONE" }, [done], "2026-12-23"), null);
  assert.equal(stepsDoneRecipient({ ...parent, assigneeId: null }, [done], "2026-12-23"), null);
});

test("overdue step notice uses the commitment day in Vietnam and skips the same PIC", () => {
  assert.deepEqual(stepLateRecipient(parent, step), { userId: "lead", dedupeKey: "step-late:step:2026-12-05:lead" });
  assert.equal(stepLateRecipient(parent, { ...step, assigneeId: "lead" }), null);
  assert.equal(stepLateRecipient(parent, { ...step, status: "DONE" }), null);
  assert.equal(stepLateRecipient({ ...parent, status: "CANCELLED" }, step), null);
});
