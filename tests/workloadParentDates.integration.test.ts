import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { loadCompanyWorkloadInputs } from "../lib/workload/loadData";
import { activateDueRevisionTx } from "../lib/workload/revisionActivation";
import { setGrant } from "../lib/workload/settings";
import { addSubtask, deleteTaskWithSteps, resetParentDates } from "../lib/workload/taskStepsService";
import { addDays, todayVN } from "../lib/workload/timelineDates";
import { getProjectTimeline, previewOrSaveTaskPlan } from "../lib/workload/timelineService";
import { approveActivationFixture } from "./helpers/workloadActivationFixture";
import { withReviewTransaction } from "./helpers/workloadReviewFixture";

test("AUTO rollup follows active steps and MANUAL extension is atomic and adds no parent load", () =>
  withReviewTransaction(async (tx, ids) => {
    process.env.WORKLOAD_PLANNING_ENABLED = "false";
    const actor = { id: ids.admin, role: "ADMIN" };
    const from = todayVN();
    const dates = (start: number, end: number) => ({ plannedStartOn: addDays(from, start), plannedEndOn: addDays(from, end) });
    const { plannedEndOn: to } = dates(0, 12);
    const patch = async (id: string, start: number, end: number) => {
      const row = await tx.task.findUniqueOrThrow({ where: { id } });
      return { taskId: id, expectedPlanningVersion: row.planningVersion, expectedTaskUpdatedAt: row.updatedAt.toISOString(), ...dates(start, end) };
    };
    const save = async (id: string, start: number, end: number) => previewOrSaveTaskPlan(tx, actor, await patch(id, start, end), true);
    const planOf = async (id: string) => {
      const result = await getProjectTimeline(tx, actor, { projectId: ids.project, from, to });
      assert.ok(result.ok);
      const row = result.data.plans.find((plan) => plan.taskId === id);
      assert.ok(row);
      return row;
    };
    assert.ok((await save(ids.task, 1, 3)).ok);
    assert.equal((await planOf(ids.task)).parentDatesMode, null);
    const first = await addSubtask(tx, actor, { parentTaskId: ids.task, title: "First" });
    const second = await addSubtask(tx, actor, { parentTaskId: ids.task, title: "Second" });
    assert.ok(first.ok && second.ok);
    const firstId = first.data.taskId;
    const secondId = second.data.taskId;
    const before = await planOf(ids.task);
    assert.equal(before.parentDatesMode, "AUTO");
    assert.equal(before.rollupEndOn, null);
    assert.equal(before.plannedEndOn, addDays(from, 3));
    assert.ok((await save(firstId, 1, 2)).ok);
    assert.ok((await save(secondId, 2, 4)).ok);
    const cancelled = await tx.task.create({ data: { id: randomUUID(), parentTaskId: ids.task, projectId: ids.project,
      creatorId: ids.admin, status: "CANCELLED", title: "Cancelled", plannedStartOn: new Date(from), plannedEndOn: new Date(to),
    } });
    const automatic = await planOf(ids.task);
    assert.deepEqual([automatic.rollupStartOn, automatic.rollupEndOn], [addDays(from, 1), addDays(from, 4)]);
    assert.equal((await planOf(firstId)).parentDatesMode, null);
    const group = await tx.taskTimelineGroup.create({ data: { projectId: ids.project, kind: "PHASE", name: "Moved", sortOrder: 1 } });
    assert.ok((await previewOrSaveTaskPlan(tx, actor, { ...await patch(ids.task, 1, 4), groupId: group.id }, true)).ok);
    const moved = await planOf(ids.task);
    assert.deepEqual([moved.groupId, moved.parentDatesMode, moved.plannedStartOn, moved.plannedEndOn],
      [group.id, "AUTO", automatic.plannedStartOn, automatic.plannedEndOn]);
    assert.deepEqual((await Promise.all([firstId, secondId].map(planOf))).map(({ groupId }) => groupId), [group.id, group.id]);
    assert.ok((await save(ids.task, 1, 4)).ok);
    const manual = await planOf(ids.task);
    assert.equal(manual.parentDatesMode, "MANUAL");
    const outside = await patch(secondId, 2, 7);
    assert.ok((await previewOrSaveTaskPlan(tx, actor, outside, false)).ok);
    const fingerprint = async () => Promise.all([
      tx.task.findUniqueOrThrow({ where: { id: secondId } }),
      tx.taskPlanRevision.findMany({ where: { taskId: { in: [ids.task, secondId] } }, orderBy: { id: "asc" } }),
      tx.timelineAudit.count({ where: { projectId: ids.project } }),
      tx.workloadAudit.count({ where: { entityType: "TASK_STEPS", entityId: ids.task } }),
    ]);
    const intact = await fingerprint();
    const conflict = await previewOrSaveTaskPlan(tx, actor, outside, true);
    assert.ok(!conflict.ok && conflict.code === "PARENT_RANGE");
    assert.deepEqual(conflict.data, { parentTaskId: ids.task, rollupStartOn: addDays(from, 1), rollupEndOn: addDays(from, 7) });
    assert.deepEqual(await fingerprint(), intact);

    const readLoad = async () => {
      process.env.WORKLOAD_PLANNING_ENABLED = "true";
      try {
        const result = await loadCompanyWorkloadInputs(tx, actor, { from, to, asOf: new Date(), programIds: [ids.program], prepareOfficial: false });
        assert.ok(result.ok);
        return result.taskDays;
      } finally {
        process.env.WORKLOAD_PLANNING_ENABLED = "false";
      }
    };
    await tx.$executeRawUnsafe("SAVEPOINT parent_widen");
    assert.ok((await previewOrSaveTaskPlan(tx, actor, { ...outside, extendParent: false }, true)).ok);
    assert.equal((await planOf(ids.task)).plannedEndOn, addDays(from, 4));
    const narrowLoad = await readLoad();
    await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT parent_widen");
    await tx.$executeRawUnsafe("RELEASE SAVEPOINT parent_widen");
    assert.ok((await previewOrSaveTaskPlan(tx, actor, { ...outside, extendParent: true }, true)).ok);
    const widened = await planOf(ids.task);
    assert.equal(widened.parentDatesMode, "MANUAL");
    assert.equal(widened.plannedEndOn, addDays(from, 7));
    const revision = await tx.taskPlanRevision.findFirstOrThrow({ where: { taskId: ids.task, status: "APPLIED", validTo: null } });
    assert.deepEqual(revision.plannedEndOn, new Date(addDays(from, 7)));
    assert.deepEqual(await readLoad(), narrowLoad);
    assert.equal((await resetParentDates(tx, { id: ids.outsider }, ids.task)).ok, false);
    process.env.WORKLOAD_PLANNING_ENABLED = "true";
    const reset = await resetParentDates(tx, actor, ids.task);
    assert.ok(reset.ok);
    assert.equal(reset.data.parentDatesMode, "AUTO");
    assert.equal(reset.data.plannedEndOn, addDays(from, 7));
    for (const id of [firstId, secondId, cancelled.id]) assert.ok((await deleteTaskWithSteps(tx, actor, id)).ok);
    assert.equal((await tx.task.findUniqueOrThrow({ where: { id: ids.task } })).parentDatesMode, null);
  }));

test("activation of a step outside a MANUAL parent keeps the parent's own dates", () =>
  withReviewTransaction(async (tx, ids) => {
    const actor = { id: ids.admin };
    const future = addDays(todayVN(), 36);
    const own = addDays(future, -2);
    await tx.task.update({ where: { id: ids.task }, data: {
      plannedStartOn: new Date(own), plannedEndOn: new Date(own), parentDatesMode: "MANUAL",
    } });
    const made = await addSubtask(tx, actor, { parentTaskId: ids.task, title: "Late step" });
    assert.ok(made.ok);
    assert.ok((await setGrant(tx, actor, {
      kind: "PROGRAM_COORDINATOR", scopeId: ids.program, userId: ids.lead, granted: true,
      expectedGranted: false, requestKey: randomUUID(),
    })).ok);
    await approveActivationFixture(tx, { taskId: made.data.taskId, authorId: ids.admin, approverId: ids.lead, on: future, end: future });
    const activated = await activateDueRevisionTx(tx, {
      taskId: made.data.taskId, asOf: new Date(future + "T08:00:00+07:00"), activationKey: randomUUID(),
    });
    assert.equal(activated.status, "APPLIED");
    const parent = await tx.task.findUniqueOrThrow({ where: { id: ids.task } });
    assert.deepEqual(parent.plannedEndOn, new Date(own));
    assert.equal(parent.parentDatesMode, "MANUAL");
  }));
