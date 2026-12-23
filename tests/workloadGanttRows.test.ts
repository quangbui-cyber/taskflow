import assert from "node:assert/strict";
import test from "node:test";
import { buildGanttRows, emptyGanttPlan, parentEndLate } from "../components/workload/ganttRows";

const task = (id: string, order: number, assigneeId: string | null = null) => ({
  id, order, assigneeId, status: "TODO", dueDate: null, updatedAt: "2026-12-11T00:00:00.000Z",
});
const tasks = [task("plain", 0), task("parent", 1, "admin"), task("b", 3, "me"), task("a", 2, "admin")];
const steps = [
  { taskId: "a", parentTaskId: "parent", stepDone: 0, stepTotal: 0 },
  { taskId: "b", parentTaskId: "parent", stepDone: 0, stepTotal: 0 },
];
const options = { tasks, plans: new Map(tasks.map((item) => [item.id, emptyGanttPlan(item)])), timeline: { groups: [], taskSteps: steps },
  today: "2026-12-11", collapsedParents: new Set<string>(), adding: null, addingStep: null };
const rows = (level: "ALL" | "STEPS" | "TASKS" | "MINE", collapsedParents = new Set<string>()) =>
  buildGanttRows({ ...options, level, collapsedParents, currentUserId: "me" })
    .flatMap((row) => row.kind === "task" ? [[row.task.id, row.stt]] : []);

test("step order and stable numbers are assigned before filters and collapse", () => {
  assert.deepEqual(rows("ALL"), [["plain", "1"], ["parent", "2"], ["a", "2.1"], ["b", "2.2"]]);
  assert.deepEqual(rows("STEPS"), [["a", "2.1"], ["b", "2.2"]]);
  assert.deepEqual(rows("TASKS"), [["plain", "1"], ["parent", "2"]]);
  assert.deepEqual(rows("MINE"), [["parent", "2"], ["b", "2.2"]]);
  assert.deepEqual(rows("ALL", new Set(["parent"])), [["plain", "1"], ["parent", "2"]]);
  assert.deepEqual(rows("STEPS", new Set(["parent"])), [["a", "2.1"], ["b", "2.2"]]);
});

test("the parent's finish displays overdue steps and manual ranges outside the rollup", () => {
  const plan = { ...emptyGanttPlan(tasks[1]), parentDatesMode: "MANUAL" as const, plannedStartOn: "2026-12-11",
    plannedEndOn: "2026-12-14", rollupStartOn: "2026-12-11", rollupEndOn: "2026-12-15" };
  assert.equal(parentEndLate(plan, [], options.today), true);
  assert.equal(parentEndLate({ ...plan, parentDatesMode: "AUTO" }, [], options.today), false);
  assert.equal(parentEndLate({ ...plan, parentDatesMode: "AUTO" }, [{
    status: "TODO", dueDate: null, plannedEndOn: "2026-12-10",
  }], options.today), true);
  assert.equal(parentEndLate({ ...plan, parentDatesMode: "AUTO" }, [{
    status: "DONE", dueDate: null, plannedEndOn: "2026-12-10",
  }], options.today), false);
});
