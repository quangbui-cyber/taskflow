import assert from "node:assert/strict";
import test from "node:test";
import { projectTaskStepLoad, type StepLoadEvent } from "../lib/workload/taskStepLoadHistory";

const step = { id: "work", parentTaskId: "b" };
const tasks = [{ id: "a" }, { id: "b" }, step];
const attach: StepLoadEvent = {
  parentTaskId: "a", stepIds: [step.id], eventType: "STEP_ATTACHED", sequence: 1, effectiveOn: "2026-02-06",
  scheduled: true, shellFromAfter: "2026-02-06", openLockIds: [],
};
const detach: StepLoadEvent = {
  ...attach, eventType: "STEP_DETACHED", sequence: 2, effectiveOn: "2026-02-07", shellFromAfter: null,
};
const transfer: StepLoadEvent = {
  ...attach, parentTaskId: "b", effectiveOn: "2026-02-07", shellFromAfter: "2026-02-07", openLockIds: ["old-lock"],
};
const kept = (events: StepLoadEvent[], day: string, locks = new Map<string, string>()) => {
  const projection = projectTaskStepLoad(events, locks);
  return tasks.filter((task) => projection.acceptsLoad(task, day)).map(({ id }) => id);
};

test("a scheduled existing task is standalone before attach and after detach", () => {
  assert.deepEqual(kept([attach, detach], "2026-02-05"), ["a", "b", "work"]);
  assert.deepEqual(kept([attach, detach], "2026-02-06"), ["b", "work"]);
  assert.deepEqual(kept([attach, detach], "2026-02-07"), ["a", "b", "work"]);
});

test("transfer replays both parents and honors the original lock receipt", () => {
  const events = [transfer, { ...detach, openLockIds: ["old-lock"] }, attach];
  assert.deepEqual(kept(events, "2026-02-07"), ["a", "work"]);
  assert.deepEqual(kept(events, "2026-02-07", new Map([["2026-02-01", "old-lock"]])), ["b", "work"]);
});

test("an attached unscheduled task uses no load and a created step starts with no load", () => {
  assert.deepEqual(kept([{ ...attach, scheduled: false, shellFromAfter: null }], "2026-02-06"), ["a", "b"]);
  assert.deepEqual(kept([{ ...attach, eventType: "STEP_ADDED", shellFromAfter: null }], "2026-02-06"), ["a", "b"]);
});
