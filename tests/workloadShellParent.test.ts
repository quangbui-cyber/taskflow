import assert from "node:assert/strict";
import test from "node:test";
import { countOpenTasksByPersonDay, summarizeOpenTasks } from "../lib/workload/taskCounts";
import { projectTaskStepLoad, type StepLoadEvent } from "../lib/workload/taskStepLoadHistory";
import { isShellOn } from "../lib/workload/taskSteps";

const parent = { id: "parent" };
const child = { id: "child", parentTaskId: "parent" };
const event = (sequence: number, eventType: StepLoadEvent["eventType"], effectiveOn: string,
  shellFromAfter: string | null, openLockIds: string[] = []): StepLoadEvent =>
  ({ sequence, eventType, effectiveOn, shellFromAfter, openLockIds, parentTaskId: parent.id, stepIds: [child.id] });

test("a shell starts at the projected effective date", () => {
  assert.equal(isShellOn({ shellFrom: null }, "2026-12-15"), false);
  assert.equal(isShellOn({ shellFrom: "2026-12-15" }, "2026-12-14"), false);
  assert.equal(isShellOn({ shellFrom: "2026-12-15" }, "2026-12-15"), true);
});

test("load starts with scheduling and returns to the parent at unschedule or deletion", () => {
  const history = projectTaskStepLoad([
    event(3, "STEP_UNSCHEDULED", "2026-12-18", null),
    event(1, "STEP_ADDED", "2026-12-11", null),
    event(2, "STEP_SCHEDULED", "2026-12-12", "2026-12-12"),
    event(4, "STEP_SCHEDULED", "2026-12-20", "2026-12-20"),
    event(5, "STEP_DELETED", "2026-12-22", null),
  ], new Map());
  for (const [day, shell] of [
    ["2026-12-10", false], ["2026-12-11", false], ["2026-12-12", true],
    ["2026-12-18", false], ["2026-12-20", true], ["2026-12-22", false],
  ] as const) {
    assert.equal(history.acceptsLoad(parent, day), !shell);
    assert.equal(history.acceptsLoad({ id: child.id }, day), shell);
    assert.equal(history.acceptsLoad({ id: "ordinary" }, day), true);
  }
});

test("an event ignored by an earlier lock applies when the period is locked again", () => {
  const events = [
    event(1, "STEP_ADDED", "2026-12-01", null),
    event(2, "STEP_SCHEDULED", "2026-12-03", "2026-12-03", ["first"]),
  ];
  const first = projectTaskStepLoad(events, new Map([["2026-12-01", "first"]]));
  const second = projectTaskStepLoad(events, new Map([["2026-12-01", "second"]]));
  assert.equal(first.isShellAt(parent.id, "2026-12-04"), false);
  assert.equal(first.acceptsLoad(child, "2026-12-04"), false);
  assert.equal(second.isShellAt(parent.id, "2026-12-04"), true);
  assert.equal(second.acceptsLoad(child, "2026-12-04"), true);
  assert.equal(first.acceptsLoad(child, "2027-01-04"), true);
});

test("open work counts omit only the parent shell and preserve its due warning", () => {
  const assignee = { id: "person", name: "Person", avatarUrl: null };
  const base = { status: "TODO", assigneeId: assignee.id, assignee, plannedStartOn: null, plannedEndOn: null, dueDate: null };
  const tasks = [
    { ...base, id: parent.id, dueDate: new Date("2026-12-01"), isShellAt: (date: string) => date >= "2026-12-12" },
    { ...base, id: child.id },
  ];
  assert.equal(countOpenTasksByPersonDay(tasks, "2026-12-10", "2026-12-13", "2026-12-12")[0].unplanned, 1);
  assert.equal(countOpenTasksByPersonDay(tasks, "2026-12-10", "2026-12-13", "2026-12-11")[0].unplanned, 2);
  assert.deepEqual(summarizeOpenTasks(tasks, "2026-12-12"), {
    open: 1, overdue: 1, unplanned: 1, unassigned: 0, deadlineConflicts: 0,
  });
  const planned = tasks.map((task) => ({ ...task, plannedStartOn: new Date("2026-12-11"), plannedEndOn: new Date("2026-12-12") }));
  assert.deepEqual(countOpenTasksByPersonDay(planned, "2026-12-11", "2026-12-12", "2026-12-12")[0].counts,
    [{ date: "2026-12-11", count: 2 }, { date: "2026-12-12", count: 1 }]);
});
