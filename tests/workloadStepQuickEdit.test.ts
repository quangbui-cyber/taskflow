import assert from "node:assert/strict";
import test from "node:test";
import { stepDuePatch, stepTickStatus } from "../components/workload/stepQuickEdit";

test("changing a step's due day keeps its time and moves a same-day start", () => {
  assert.deepEqual(stepDuePatch({ startDate: null, dueDate: null }, "2026-12-30"), { dueDate: "2026-12-30T10:00:00.000Z" });
  assert.deepEqual(stepDuePatch({ startDate: "2026-12-24T17:30:00.000Z", dueDate: "2026-12-24T18:30:00.000Z" }, "2027-01-02"),
    { dueDate: "2027-01-01T18:30:00.000Z", startDate: "2027-01-01T17:30:00.000Z" });
  assert.deepEqual(stepDuePatch({ startDate: "2026-12-24T01:00:00.000Z", dueDate: "2026-12-24T02:00:00.000Z" }, null), { dueDate: null, startDate: null });
  assert.deepEqual(stepDuePatch({ startDate: null, dueDate: "2026-12-24T02:00:00.000Z" }, null), { dueDate: null });
});

test("the tick follows review permissions and restores the previous status", () => {
  const step = (status: string) => ({ status, assigneeId: "pic", creator: { id: "creator" } }) as never;
  assert.equal(stepTickStatus(step("IN_PROGRESS"), "other", true), "DONE");
  assert.equal(stepTickStatus(step("WAITING_APPROVAL"), "creator", true), "DONE");
  assert.equal(stepTickStatus(step("WAITING_APPROVAL"), "other", true), null);
  assert.equal(stepTickStatus(step("DONE"), "other", true, "IN_PROGRESS"), "IN_PROGRESS");
  assert.equal(stepTickStatus(step("DONE"), "other", true, "WAITING_APPROVAL"), "TODO");
  assert.equal(stepTickStatus(step("DONE"), "other", true), "TODO");
});
