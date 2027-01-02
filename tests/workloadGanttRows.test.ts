import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_GANTT_PREFS, readGanttPrefs, writeGanttPrefs } from "../components/workload/ganttPrefs";
import { buildGanttRows, emptyGanttPlan, parentEndLate, UNASSIGNED_PIC } from "../components/workload/ganttRows";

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

test("PIC and status filters keep matching steps under their parent with unchanged numbers", () => {
  const filtered = (extra: object, plans = options.plans) =>
    buildGanttRows({ ...options, plans, level: "ALL", currentUserId: "me", ...extra })
      .flatMap((row) => row.kind === "task" ? [[row.task.id, row.stt]] : []);
  assert.deepEqual(filtered({ pic: "me" }), [["parent", "2"], ["b", "2.2"]]);
  assert.deepEqual(filtered({ pic: UNASSIGNED_PIC }), [["plain", "1"]]);
  assert.deepEqual(filtered({ pic: "me", level: "MINE" }), [["parent", "2"], ["b", "2.2"]]);

  const closed = tasks.map((item) => item.id === "a" || item.id === "plain" ? { ...item, status: "DONE" } : item);
  assert.deepEqual(filtered({ tasks: closed, status: "OPEN" }), [["parent", "2"], ["b", "2.2"]]);

  const late = new Map(options.plans).set("b", { ...emptyGanttPlan(tasks[2]), plannedStartOn: "2026-12-09", plannedEndOn: "2026-12-10" });
  assert.deepEqual(filtered({ status: "LATE" }, late), [["parent", "2"], ["b", "2.2"]]);
  assert.deepEqual(filtered({ status: "LATE", pic: "admin" }, late), []);
  assert.deepEqual(filtered({ status: "LATE" }), []);
});

test("the late filter matches the red finish cell of a manual parent", () => {
  const manual = new Map(options.plans).set("parent", { ...emptyGanttPlan(tasks[1]), parentDatesMode: "MANUAL" as const,
    plannedStartOn: "2026-12-11", plannedEndOn: "2026-12-14", rollupStartOn: "2026-12-11", rollupEndOn: "2026-12-15" });
  const found = buildGanttRows({ ...options, plans: manual, level: "ALL", status: "LATE" });
  assert.deepEqual(found.flatMap((row) => row.kind === "task" ? [row.task.id] : []), ["parent"]);
});

test("collapsed groups keep their header and count, and filters hide empty groups", () => {
  const group = (id: string, sortOrder: number) => ({ id, projectId: "p", kind: "PHASE", name: id, parentId: null, sortOrder, version: 1 }) as never;
  const plans = new Map(options.plans).set("plain", { ...emptyGanttPlan(tasks[0]), groupId: "g1" });
  const timeline = { groups: [group("g1", 1), group("g2", 2)], taskSteps: steps };
  const summary = (extra: object) => buildGanttRows({ ...options, plans, timeline, level: "ALL", ...extra })
    .flatMap((row): unknown[] => row.kind === "group" ? [[row.group.id, row.taskCount, row.collapsed]] : row.kind === "task" ? [row.task.id] : []);
  assert.deepEqual(summary({ collapsedGroups: new Set(["g1", "s-unplanned"]) }), [["g1", 1, true], ["g2", 0, false]]);
  assert.deepEqual(summary({ pic: "me" }), ["parent", "b"]);
});

test("tasks starting on the same day follow their numeric order", () => {
  const same = [task("ten", 10), task("two", 2), task("earlier", 30)];
  const plans = new Map(same.map((item) => [item.id, { ...emptyGanttPlan(item),
    plannedStartOn: item.id === "earlier" ? "2026-12-11" : "2026-12-12", plannedEndOn: "2026-12-14" }]));
  const result = buildGanttRows({ ...options, tasks: same, plans, timeline: { groups: [], taskSteps: [] }, level: "ALL" })
    .flatMap((row) => row.kind === "task" ? [[row.task.id, row.stt]] : []);
  assert.deepEqual(result, [["earlier", "1"], ["two", "2"], ["ten", "3"]]);
});

test("a closed parent is no longer late", () => {
  const due = "2026-12-09T10:00:00.000Z";
  const plans = new Map(options.plans).set("parent", { ...emptyGanttPlan(tasks[1]), dueDate: due, parentDatesMode: "AUTO" as const,
    rollupStartOn: "2026-12-08", rollupEndOn: "2026-12-10" });
  const late = (status: string) => buildGanttRows({ ...options, plans, level: "ALL", status: "LATE",
    tasks: tasks.map((item) => item.id === "parent" ? { ...item, status } : item) })
    .flatMap((row) => row.kind === "task" ? [row.task.id] : []);
  assert.deepEqual(late("IN_PROGRESS"), ["parent"]);
  assert.deepEqual(late("DONE"), []);
});

test("Gantt filters are remembered and unknown values fall back to no filter", () => {
  const store = new Map<string, string>();
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: {
    getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => store.set(key, value),
  } } });
  try {
    writeGanttPrefs("me", "project", { ...DEFAULT_GANTT_PREFS, pic: "admin", status: "LATE" });
    assert.deepEqual(readGanttPrefs("me", "project"), { ...DEFAULT_GANTT_PREFS, pic: "admin", status: "LATE" });
    const [key] = store.keys();
    store.set(key, JSON.stringify({ level: "MINE", status: "OLD" }));
    assert.deepEqual(readGanttPrefs("me", "project"), { ...DEFAULT_GANTT_PREFS, level: "MINE" });
  } finally {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  }
});
