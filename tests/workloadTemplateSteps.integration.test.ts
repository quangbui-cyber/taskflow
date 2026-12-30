import { recordNewTaskRevisionsTx } from "../lib/workload/revisionBootstrap";
import { resolveAppliedPlanAt } from "../lib/workload/revisionResolver";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { activateDueRevisionTx } from "../lib/workload/revisionActivation";
import { setGrant, setPeriodLock } from "../lib/workload/settings";
import { saveTaskPlanCoreTx } from "../lib/workload/taskPlan";
import { addSubtask, deleteTaskWithSteps } from "../lib/workload/taskStepsService";
import { addDays, startOfMonth, todayVN } from "../lib/workload/timelineDates";
import { getProjectTimeline } from "../lib/workload/timelineService";
import { applyTimelineTemplate, previewTimelineTemplate, saveTimelineTemplate } from "../lib/workload/timelineTemplates";
import { approveActivationFixture } from "./helpers/workloadActivationFixture";
import { withReviewTransaction } from "./helpers/workloadReviewFixture";

test("direct scheduling and deleting a final scheduled step update the parent without losing revisions", () =>
  withReviewTransaction(async (tx, ids) => {
    process.env.WORKLOAD_PLANNING_ENABLED = "false";
    const actor = { id: ids.admin, role: "ADMIN" };
    const first = await addSubtask(tx, actor, { parentTaskId: ids.task, title: "First step" });
    const second = await addSubtask(tx, actor, { parentTaskId: ids.task, title: "Second step" });
    assert.ok(first.ok && second.ok);
    const firstId = first.data.taskId;
    const today = todayVN();
    const date = addDays(today, 3);
    const plan = async (start: string | null) => {
      const row = await tx.task.findUniqueOrThrow({ where: { id: firstId } });
      return saveTaskPlanCoreTx(tx, {
        taskId: firstId, expectedTaskUpdatedAt: row.updatedAt.toISOString(), expectedPlanningVersion: row.planningVersion,
        plannedStartOn: start, plannedEndOn: start,
      }, actor);
    };
    const shellFrom = async () => (await tx.task.findUniqueOrThrow({ where: { id: ids.task } })).shellFrom;
    const day = new Date(today);
    assert.ok((await plan(date)).ok);
    assert.deepEqual(await shellFrom(), day);
    assert.ok((await plan(null)).ok);
    assert.equal(await shellFrom(), null);
    assert.ok((await plan(addDays(today, -3))).ok);
    assert.deepEqual(await shellFrom(), day);
    assert.equal((await deleteTaskWithSteps(tx, actor, ids.task)).ok, false);
    assert.ok((await deleteTaskWithSteps(tx, actor, firstId)).ok);
    assert.equal(await shellFrom(), null);
    const revision = await tx.taskPlanRevision.findFirstOrThrow({ where: { taskId: firstId, status: "APPLIED" } });
    assert.equal(revision.liveTaskId, null);
    assert.deepEqual(revision.validFrom, day);
    const audits = await tx.workloadAudit.findMany({ where: { entityType: "TASK_STEPS", entityId: ids.task } });
    assert.deepEqual(audits.map((row) => row.after as { eventType: string; sequence: number; effectiveOn: string })
      .sort((a, b) => a.sequence - b.sequence).map(({ eventType, effectiveOn }) => [eventType, effectiveOn]),
      ["STEP_ADDED", "STEP_ADDED", "STEP_SCHEDULED", "STEP_UNSCHEDULED", "STEP_SCHEDULED", "STEP_DELETED"]
        .map((event) => [event, today]));
    await tx.project.delete({ where: { id: ids.project } });
    assert.equal(await tx.task.count({ where: { id: second.data.taskId } }), 0);
  }));

test("activating an approved step plan uses the revision date and timeline counts active steps", () =>
  withReviewTransaction(async (tx, ids) => {
    const actor = { id: ids.admin };
    const created = await addSubtask(tx, actor, { parentTaskId: ids.task, title: "Approved step" });
    assert.ok(created.ok);
    const stepId = created.data.taskId;
    assert.ok((await setGrant(tx, actor, {
      kind: "PROGRAM_COORDINATOR", scopeId: ids.program, userId: ids.lead, granted: true, expectedGranted: false,
      requestKey: randomUUID(),
    })).ok);
    const on = addDays(todayVN(), 35);
    const end = addDays(on, 3);
    const revisionId = await approveActivationFixture(tx, {
      taskId: stepId, authorId: ids.admin, approverId: ids.lead, on, end,
    });
    const activated = await activateDueRevisionTx(tx, { taskId: stepId, asOf: new Date(on + "T10:00:00+07:00"), activationKey: randomUUID() });
    assert.equal(activated.status, "APPLIED");
    const revision = await tx.taskPlanRevision.findUniqueOrThrow({ where: { id: revisionId } });
    assert.deepEqual((await tx.task.findUniqueOrThrow({ where: { id: ids.task } })).shellFrom, revision.validFrom);
    await tx.task.create({ data: {
      creatorId: ids.admin, projectId: ids.project, parentTaskId: ids.task, title: "Cancelled", status: "CANCELLED",
    } });
    const data = await getProjectTimeline(tx, actor, { projectId: ids.project, from: on, to: end });
    assert.ok(data.ok);
    assert.deepEqual(data.data.taskSteps.find(({ taskId }) => taskId === ids.task),
      { taskId: ids.task, parentTaskId: null, stepDone: 0, stepTotal: 1 });
    const removedOn = addDays(on, 1);
    const removedId = await approveActivationFixture(tx, {
      taskId: stepId, authorId: ids.admin, approverId: ids.lead, on: removedOn, end: removedOn, unschedule: true,
    });
    const removed = await activateDueRevisionTx(tx, {
      taskId: stepId, asOf: new Date(removedOn + "T10:00:00+07:00"), activationKey: randomUUID(),
    });
    assert.equal(removed.status, "APPLIED");
    assert.equal((await tx.task.findUniqueOrThrow({ where: { id: ids.task } })).shellFrom, null);
    const removedRevision = await tx.taskPlanRevision.findUniqueOrThrow({ where: { id: removedId } });
    assert.deepEqual(removedRevision.validFrom, new Date(removedOn));
  }));

test("event template capture excludes steps and apply creates ordinary project tasks", () =>
  withReviewTransaction(async (tx, ids) => {
    process.env.WORKLOAD_PLANNING_ENABLED = "false";
    const actor = { id: ids.admin };
    const on = addDays(todayVN(), 15);
    const day = new Date(on);
    await tx.project.update({ where: { id: ids.project }, data: { executionStartAt: day } });
    await tx.workCalendarVersion.create({ data: { projectId: ids.project, effectiveFrom: new Date(todayVN()),
      version: 1, weekdays: [1, 2, 3, 4, 5], exceptions: [],
    } });
    await tx.task.update({ where: { id: ids.task }, data: { plannedStartOn: day, plannedEndOn: day } });
    await tx.task.create({ data: {
      creatorId: ids.admin, projectId: ids.project, parentTaskId: ids.task, title: "Excluded",
      plannedStartOn: day, plannedEndOn: day,
    } });
    const saved = await saveTimelineTemplate(tx, actor, {
      projectId: ids.project, name: "Event template", kind: "CONFERENCE", shared: false,
    });
    assert.ok(saved.ok);
    assert.equal(saved.data.taskCount, 1);
    const preview = await previewTimelineTemplate(tx, actor, { projectId: ids.project, templateId: saved.data.id, eventDate: on });
    assert.ok(preview.ok);
    const applied = await applyTimelineTemplate(tx, actor, {
      requestId: randomUUID(), calendarFingerprint: preview.data.calendarFingerprint,
      projectId: ids.project, templateId: saved.data.id, templateVersion: saved.data.version, eventDate: on, taskKeys: [ids.task],
    });
    assert.ok(applied.ok, JSON.stringify(applied));
    assert.equal(applied.data.createdTaskIds.length, 1);
    assert.equal((await tx.task.findUniqueOrThrow({ where: { id: applied.data.createdTaskIds[0] } })).parentTaskId, null);
  }));

test("direct scheduling clamps a move into a locked period and keeps the old revision there", () =>
  withReviewTransaction(async (tx, ids) => {
    const actor = { id: ids.admin };
    const month = startOfMonth(todayVN());
    const previousMonth = startOfMonth(addDays(month, -1));
    const previousOn = addDays(previousMonth, 2);
    const lockedOn = addDays(previousMonth, 7);
    const futureStart = addDays(month, 8);
    const step = await tx.task.create({ data: {
      title: "Protected step", creatorId: ids.admin, projectId: ids.project, parentTaskId: ids.task,
      plannedStartOn: new Date(futureStart), plannedEndOn: new Date(futureStart), createdAt: new Date(previousOn),
    } });
    await recordNewTaskRevisionsTx(tx, [step]);
    await tx.task.update({ where: { id: ids.task }, data: { shellFrom: new Date(futureStart) } });
    const lock = await setPeriodLock(tx, actor, { month: previousMonth.slice(0, 7), reason: "wl-48 fixture", requestKey: randomUUID() });
    assert.ok(lock.ok);
    const prior = await resolveAppliedPlanAt(tx, step.id, lockedOn);
    assert.ok(prior);
    process.env.WORKLOAD_PLANNING_ENABLED = "false";
    const change = await saveTaskPlanCoreTx(tx, {
      taskId: step.id, expectedTaskUpdatedAt: step.updatedAt.toISOString(), expectedPlanningVersion: step.planningVersion,
      plannedStartOn: lockedOn, plannedEndOn: futureStart,
    }, actor);
    assert.ok(change.ok, JSON.stringify(change));
    const protectedRevision = await resolveAppliedPlanAt(tx, step.id, lockedOn);
    assert.equal(protectedRevision?.id, prior.id);
    assert.deepEqual(protectedRevision?.plannedStartOn, prior.plannedStartOn);
    assert.deepEqual((await resolveAppliedPlanAt(tx, step.id, month))?.validFrom, new Date(month));
    assert.deepEqual((await tx.task.findUniqueOrThrow({ where: { id: ids.task } })).shellFrom, new Date(month));
  }));
