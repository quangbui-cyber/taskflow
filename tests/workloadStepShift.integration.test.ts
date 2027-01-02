import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { calculateWorkload } from "../lib/workload/engine";
import { loadCompanyWorkloadInputs } from "../lib/workload/loadData";
import { saveMilestoneConstraintTx } from "../lib/workload/milestoneConstraints";
import { recordNewTaskRevisionsTx } from "../lib/workload/revisionBootstrap";
import { setPeriodLock } from "../lib/workload/settings";
import { previewShiftSteps, shiftSteps } from "../lib/workload/stepShift";
import { mutateTaskWithReview } from "../lib/workload/taskReview";
import { addDays, startOfMonth, todayVN } from "../lib/workload/timelineDates";
import { getProjectTimeline, saveDependencyStageA } from "../lib/workload/timelineService";
import { withReviewTransaction } from "./helpers/workloadReviewFixture";
import type { TimelineTx } from "../lib/workload/timelineAccess";

const iso = (day: string, hour: string) => new Date(day + "T" + hour + ":00+07:00");
const code = (result: { ok: true } | { ok: false; code: string }) => result.ok ? "OK" : result.code;

test("preview is read-only and an atomic shift updates revisions, hours and native status saves", () =>
  withReviewTransaction(async (tx, ids) => {
    const actor = { id: ids.admin };
    const today = todayVN();
    const earlier = addDays(startOfMonth(today), -3);
    const due = addDays(today, 4);
    const shifted = addDays(due, 3);
    const make = (title: string, extra?: { parentTaskId?: string; status?: "DONE"; parentDatesMode?: "MANUAL" }) =>
      tx.task.create({ data: {
        id: randomUUID(), projectId: ids.project, creatorId: actor.id, title, assigneeId: ids.lead, createdAt: new Date(earlier),
        plannedStartOn: new Date(earlier), plannedEndOn: new Date(due), startDate: iso(due, "09:15"), dueDate: iso(due, "16:45"), ...extra,
      } });
    const parent = await make("Parent", { parentDatesMode: "MANUAL" });
    const open = await make("Open", { parentTaskId: parent.id });
    const done = await make("Closed", { parentTaskId: parent.id, status: "DONE" });
    const successor = await tx.task.create({ data: {
      projectId: ids.project, title: "Following", creatorId: actor.id,
      plannedStartOn: new Date(addDays(due, 1)), plannedEndOn: new Date(addDays(due, 2)),
    } });
    await recordNewTaskRevisionsTx(tx, [parent, open, done, successor]);
    await tx.workCalendarVersion.create({ data: {
      projectId: ids.project, version: 1, effectiveFrom: new Date(earlier), publishedAt: new Date(),
      weekdays: [1, 2, 3, 4, 5, 6, 7], exceptions: [],
    } });
    const milestone = await tx.projectMilestone.create({ data: {
      projectId: ids.project, title: "Fixed", onDate: new Date(addDays(due, 1)), isFixed: true,
    } });
    const input = { parentTaskId: parent.id, newDueDate: shifted };
    const taskIds = [parent.id, open.id, done.id, successor.id];
    const state = async () => ({
      tasks: await tx.task.findMany({ where: { id: { in: taskIds } }, orderBy: { id: "asc" } }),
      revisions: await tx.taskPlanRevision.findMany({ where: { taskId: { in: taskIds } }, orderBy: { id: "asc" } }),
      audits: await tx.timelineAudit.count({ where: { projectId: ids.project } }),
    });
    process.env.WORKLOAD_PLANNING_ENABLED = "false";
    assert.ok((await saveDependencyStageA(tx, actor, { predecessorId: open.id, successorId: successor.id,
      type: "FS", lagWorkingDays: 0 })).ok);
    const constraint = await saveMilestoneConstraintTx(tx, actor, {
      taskId: open.id, milestoneId: milestone.id, boundary: "FINISH", relation: "ON_OR_BEFORE",
    });
    assert.ok(constraint.ok);
    const original = await state();
    const preview = await previewShiftSteps(tx, actor, input);
    assert.ok(preview.ok);
    assert.equal(preview.data.deltaDays, 3);
    assert.deepEqual(preview.data.moves.map(({ taskId }) => taskId), [open.id]);
    assert.equal(preview.data.toDueDate, iso(shifted, "16:45").toISOString());
    assert.ok(preview.data.moves[0].conflicts.some(({ kind }) => kind === "FIXED_MILESTONE"));
    assert.deepEqual(await state(), original);
    assert.equal(code(await previewShiftSteps(tx, { id: ids.outsider }, input)), "FORBIDDEN");
    assert.equal(code(await shiftSteps(tx, { id: ids.outsider }, input)), "FORBIDDEN");
    process.env.WORKLOAD_PLANNING_ENABLED = "true";
    const gated = await previewShiftSteps(tx, actor, input);
    assert.ok(gated.ok && gated.data.requiresApproval);
    assert.equal(preview.data.requiresApproval, false);
    assert.equal(code(await shiftSteps(tx, actor, input)), "PLAN_APPROVAL_REQUIRED");
    assert.deepEqual(await state(), original);
    process.env.WORKLOAD_PLANNING_ENABLED = "false";
    const blocked = await shiftSteps(tx, actor, input);
    assert.equal(code(blocked), "INVALID");
    assert.ok(!blocked.ok && blocked.conflicts?.some(({ kind, milestoneId }) => kind === "FIXED_MILESTONE" && milestoneId === milestone.id));
    assert.deepEqual(await state(), original);
    await tx.milestoneTaskConstraint.delete({ where: { id: constraint.data.id } });

    const lastMonth = earlier.slice(0, 7);
    process.env.WORKLOAD_PLANNING_ENABLED = "true";
    assert.ok((await setPeriodLock(tx, actor, { month: lastMonth, requestKey: randomUUID(), reason: "Prior shift snapshot" })).ok);
    const readLocked = async () => {
      const previousDay = addDays(startOfMonth(today), -1);
      const result = await loadCompanyWorkloadInputs(tx, actor, {
        from: earlier, to: previousDay, asOf: new Date(), programIds: [ids.program],
      });
      assert.ok(result.ok, JSON.stringify(result));
      return { taskDays: result.taskDays, snapshot: calculateWorkload(result) };
    };
    const frozen = await readLocked();
    process.env.WORKLOAD_PLANNING_ENABLED = "false";
    const warn = await previewShiftSteps(tx, actor, input);
    assert.ok(warn.ok);
    assert.deepEqual(warn.data.moves[0].conflicts.map(({ kind }) => kind), ["LOCKED_PERIOD", "FIXED_MILESTONE"]);

    const saved = await shiftSteps(tx, actor, input);
    assert.ok(saved.ok, JSON.stringify(saved));
    for (const task of [parent, open]) {
      const current = await tx.task.findUniqueOrThrow({ where: { id: task.id } });
      assert.deepEqual(current.plannedStartOn, new Date(addDays(earlier, 3)));
      assert.deepEqual(current.plannedEndOn, new Date(shifted));
      assert.deepEqual(current.startDate, iso(shifted, "09:15"));
      assert.deepEqual(current.dueDate, iso(shifted, "16:45"));
      const revision = await tx.taskPlanRevision.findFirstOrThrow({ where: { taskId: task.id, status: "APPLIED", validTo: null } });
      assert.deepEqual(revision.plannedEndOn, current.plannedEndOn);
      assert.deepEqual(revision.plannedStartOn, current.plannedStartOn);
      assert.ok(revision.validFrom! >= new Date(startOfMonth(today)));
      assert.ok((await mutateTaskWithReview(tx, actor, { taskId: task.id, status: "IN_PROGRESS",
        expectedUpdatedAt: task.id === parent.id ? saved.data.taskUpdatedAt : current.updatedAt.toISOString(), data: {} })).ok);
    }
    assert.equal((await tx.task.findUniqueOrThrow({ where: { id: parent.id } })).parentDatesMode, "MANUAL");
    assert.deepEqual(await tx.task.findUniqueOrThrow({ where: { id: done.id } }), done);
    assert.deepEqual(await tx.task.findUniqueOrThrow({ where: { id: successor.id } }), successor);
    assert.equal(await tx.timelineAudit.count({ where: { projectId: ids.project, kind: "STEPS_SHIFTED" } }), 1);
    assert.equal(await tx.timelineAudit.count({ where: { projectId: ids.project, kind: "PLAN_SAVED" } }), 2);
    const timeline = await getProjectTimeline(tx, actor, { projectId: ids.project, from: earlier, to: shifted });
    assert.ok(timeline.ok);
    assert.ok(timeline.data.conflicts.some(({ dependencyId }) => dependencyId));
    process.env.WORKLOAD_PLANNING_ENABLED = "true";
    assert.deepEqual(await readLocked(), frozen);
    assert.ok((await setPeriodLock(tx, actor, { month: today.slice(0, 7), requestKey: randomUUID(), reason: "Close current fixture month" })).ok);
    process.env.WORKLOAD_PLANNING_ENABLED = "false";
    const locked = await state();
    assert.equal(code(await shiftSteps(tx, actor, { ...input, newDueDate: addDays(shifted, 3) })), "PERIOD_LOCKED");
    assert.deepEqual(await state(), locked);
  }));

test("planning allows a due-only shift and protects a manual parent schedule", () =>
  withReviewTransaction(async (tx, ids) => {
    const actor = { id: ids.admin };
    const today = todayVN();
    const due = addDays(today, 3);
    const moved = addDays(due, 3);
    const parent = await tx.task.create({ data: {
      projectId: ids.project, title: "Manual", creatorId: actor.id, parentDatesMode: "MANUAL",
      plannedStartOn: new Date(today), plannedEndOn: new Date(due), dueDate: iso(due, "14:00"), startDate: iso(due, "10:00"),
    } });
    const child = await tx.task.create({ data: {
      projectId: ids.project, title: "Due only", creatorId: actor.id, parentTaskId: parent.id,
      dueDate: iso(due, "14:00"), startDate: iso(due, "10:00"),
    } });
    await recordNewTaskRevisionsTx(tx, [parent, child]);
    const input = { parentTaskId: parent.id, newDueDate: moved };
    const revisions = await tx.taskPlanRevision.count({ where: { taskId: { in: [parent.id, child.id] } } });
    assert.equal(code(await shiftSteps(tx, actor, input)), "PLAN_APPROVAL_REQUIRED");
    assert.deepEqual(await tx.task.findUniqueOrThrow({ where: { id: parent.id } }), parent);
    assert.deepEqual(await tx.task.findUniqueOrThrow({ where: { id: child.id } }), child);
    assert.equal(await tx.taskPlanRevision.count({ where: { taskId: { in: [parent.id, child.id] } } }), revisions);
    await tx.task.update({ where: { id: parent.id }, data: { parentDatesMode: "AUTO", plannedStartOn: null, plannedEndOn: null } });
    assert.equal(code(await shiftSteps(tx, actor, { ...input, newDueDate: iso(moved, "08:00").toISOString() })), "INVALID");
    assert.deepEqual(await tx.task.findUniqueOrThrow({ where: { id: child.id } }), child);
    const applied = await shiftSteps(tx, actor, input);
    assert.ok(applied.ok);
    const current = await tx.task.findUniqueOrThrow({ where: { id: child.id } });
    assert.deepEqual(current.startDate, iso(moved, "10:00"));
    assert.deepEqual(current.dueDate, iso(moved, "14:00"));
    assert.equal(current.planningVersion, child.planningVersion);
    assert.equal(await tx.taskPlanRevision.count({ where: { taskId: { in: [parent.id, child.id] } } }), revisions);
  }));

test("a stale second schedule write rolls back the first schedule, due date and audit", () =>
  withReviewTransaction(async (tx, ids) => {
    process.env.WORKLOAD_PLANNING_ENABLED = "false";
    const today = todayVN();
    const due = addDays(today, 2);
    const parent = await tx.task.create({
      data: { projectId: ids.project, creatorId: ids.admin, title: "Parent", dueDate: iso(due, "14:00") },
    });
    const children = await Promise.all(["One", "Two"].map((title) => tx.task.create({ data: {
      projectId: ids.project, creatorId: ids.admin, title, parentTaskId: parent.id, dueDate: iso(due, "14:00"),
      plannedStartOn: new Date(today), plannedEndOn: new Date(due),
    } })));
    await recordNewTaskRevisionsTx(tx, [parent, ...children]);
    const idsToRead = [parent.id, ...children.map(({ id }) => id)];
    const state = async () => ({
      tasks: await tx.task.findMany({ where: { id: { in: idsToRead } }, orderBy: { id: "asc" } }),
      revisions: await tx.taskPlanRevision.findMany({ where: { taskId: { in: idsToRead } }, orderBy: { id: "asc" } }),
      audits: await tx.timelineAudit.count({ where: { projectId: ids.project } }),
    });
    const baseline = await state();
    let writes = 0;
    const task = new Proxy(tx.task, { get(target, property, receiver) {
      if (property !== "updateMany") return Reflect.get(target, property, receiver);
      return (input: Parameters<TimelineTx["task"]["updateMany"]>[0]) =>
        ++writes === 2 ? Promise.resolve({ count: 0 }) : target.updateMany(input);
    } });
    const staleTx = new Proxy(tx, { get(target, property, receiver) {
      return property === "task" ? task : Reflect.get(target, property, receiver);
    } });
    assert.equal(code(await shiftSteps(staleTx, { id: ids.admin }, { parentTaskId: parent.id, newDueDate: addDays(due, 2) })), "STALE");
    assert.equal(writes, 2);
    assert.deepEqual(await state(), baseline);
  }));
