import assert from "node:assert/strict";
import test from "node:test";
import { W64_API_KEYS } from "../lib/workload/stageAContract";
import {
  extendParentRange, isOutsideParentRange, parentDatesModeOf, placeRole, resolveShiftDue,
  resolveTemplateStepRole, roleNameKey, rollupOfSteps, shiftConflicts, shiftStepMove, structureBlockers,
} from "../lib/workload/stepHierarchy";

const plan = (plannedStartOn: string | null, plannedEndOn: string | null) => ({ plannedStartOn, plannedEndOn });

test("the approved W-64 contract exposes eight actions", () => {
  assert.deepEqual([...W64_API_KEYS], [
    "resetParentDates", "previewShiftSteps", "shiftSteps", "setStepParent",
    "listRoles", "saveRole", "getProjectRoles", "saveProjectRole",
  ]);
});

test("rollup uses scheduled steps, including completed steps, and skips cancelled steps", () => {
  const only = { ...plan("2026-12-10", "2026-12-15"), status: "DONE" };
  const steps = [{ ...plan("2026-12-01", "2026-12-28"), status: "CANCELLED" }, { ...plan(null, null), status: "TODO" }, only];
  assert.deepEqual(rollupOfSteps(steps), { rollupStartOn: "2026-12-10", rollupEndOn: "2026-12-15" });
  assert.deepEqual(rollupOfSteps([...steps, { ...plan("2026-12-09", "2026-12-11"), status: "TODO" }]),
    { rollupStartOn: "2026-12-09", rollupEndOn: "2026-12-15" });
  assert.deepEqual(rollupOfSteps(steps.slice(0, 2)), { rollupStartOn: null, rollupEndOn: null });
  assert.equal(parentDatesModeOf("MANUAL", false), null);
  assert.equal(parentDatesModeOf(null, true), "AUTO");
  assert.equal(parentDatesModeOf("MANUAL", true), "MANUAL");
});

test("a planned step outside its parent's manual range can extend either edge", () => {
  const parent = plan("2026-12-10", "2026-12-15");
  const child = plan("2026-12-08", "2026-12-17");
  assert.equal(isOutsideParentRange(parent, child), true);
  assert.equal(isOutsideParentRange(parent, parent), false);
  assert.equal(isOutsideParentRange(parent, plan(null, null)), false);
  assert.deepEqual(extendParentRange(parent, child), child);
  assert.deepEqual(extendParentRange(parent, plan("2026-12-08", "2026-12-12")), plan("2026-12-08", "2026-12-15"));
  assert.deepEqual(extendParentRange(parent, plan("2026-12-12", "2026-12-17")), plan("2026-12-10", "2026-12-17"));
});

test("date-only due changes keep the Vietnam time and shifts preserve date offsets", () => {
  const old = new Date("2026-12-10T20:30:00Z");
  assert.deepEqual(resolveShiftDue(old, "2026-12-12"), { dueDate: new Date("2026-12-11T20:30:00Z"), deltaDays: 1 });
  assert.deepEqual(resolveShiftDue(old, "2026-12-12T16:00:00+07:00"), { dueDate: new Date("2026-12-12T09:00:00Z"), deltaDays: 1 });
  assert.equal(resolveShiftDue(old, "2026-02-30T10:00:00Z"), null);
  assert.equal(resolveShiftDue(old, "12/12/26"), null);
  assert.equal(resolveShiftDue(null, "2026-12-12"), null);
  const step = {
    ...plan("2026-12-10", "2026-12-12"), taskId: "step", title: "Step",
    assigneeId: "pic", status: "TODO", dueDate: old.toISOString(),
  };
  const move = shiftStepMove(step, 2);
  assert.deepEqual(move?.to, { ...plan("2026-12-12", "2026-12-14"), dueDate: "2026-12-12T20:30:00.000Z" });
  assert.equal(shiftStepMove({ ...step, status: "DONE" }, 2), null);
  assert.equal(shiftStepMove({ ...step, status: "CANCELLED" }, 2), null);
  assert.equal(shiftStepMove({ ...step, ...plan(null, null), dueDate: null }, 2), null);
  assert.deepEqual(shiftStepMove({ ...step, ...plan(null, null) }, -2)?.to,
    { ...plan(null, null), dueDate: "2026-12-08T20:30:00.000Z" });
});

test("shift warnings distinguish a locked period, crossing a milestone and breaking its constraint", () => {
  const from = { ...plan("2026-12-10", "2026-12-12"), dueDate: null };
  const to = { ...plan("2026-12-13", "2026-12-15"), dueDate: null };
  const move = { from, to, taskId: "step", title: "Step", assigneeId: null };
  const options = {
    firstUnlockedDay: "2026-12-11",
    fixedMilestones: [{ id: "m", title: "Giao", onDate: "2026-12-13" }], constraints: [],
  };
  assert.deepEqual(shiftConflicts(move, options).map(({ kind, blocking }) => [kind, blocking]),
    [["LOCKED_PERIOD", false], ["FIXED_MILESTONE", false]]);
  const constrained = shiftConflicts(move, { ...options, constraints: [{
    taskId: "step", milestoneId: "m", boundary: "FINISH", relation: "ON_OR_BEFORE",
  }] });
  assert.equal(constrained[1].blocking, true);
  assert.deepEqual(structureBlockers([{ predecessorId: "a", successorId: "b" }], [{ milestoneId: "m" }],
    (id) => ({ a: "A", b: "B" })[id as "a" | "b"], () => "Giao"), ["Phụ thuộc A → B", "Mốc Giao"]);
});

test("legacy labels map case-insensitively and role placement remains contiguous", () => {
  const roles = [{ id: "a", name: "Pháp chế", active: false, sortOrder: 1 }, { id: "b", name: "AM", active: true, sortOrder: 2 }];
  assert.equal(roleNameKey(" PhÁp Chế "), "pháp chế");
  assert.deepEqual(resolveTemplateStepRole({ roleId: null, roleLabel: " PHÁP CHẾ " }, roles),
    { roleId: "a", roleLabel: "Pháp chế" });
  assert.deepEqual(resolveTemplateStepRole({ roleId: "b", roleLabel: "Pháp chế" }, roles), { roleId: "b", roleLabel: "AM" });
  assert.deepEqual(resolveTemplateStepRole({ roleId: null, roleLabel: " Vendor " }, roles), { roleId: null, roleLabel: "Vendor" });
  assert.deepEqual(placeRole(roles, "b", 1).map(({ id, sortOrder }) => [id, sortOrder]), [["b", 1], ["a", 2]]);
  assert.deepEqual(placeRole(roles, "a", 20).map(({ id }) => id), ["b", "a"]);
  assert.deepEqual(placeRole(roles, "b", -1).map(({ id }) => id), ["b", "a"]);
});
