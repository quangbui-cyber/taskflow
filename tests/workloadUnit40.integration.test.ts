import assert from "node:assert/strict";
import test from "node:test";
import { loadTaskWithOwner } from "../lib/taskAccess";
import { readTaskPlanning } from "../lib/workload/planningView";
import { applyDuePlanningRevisions } from "../lib/workload/revisionWorker";
import { resolveAppliedPlanAt, resolveApprovedForecastPlanAt } from "../lib/workload/revisionResolver";
import { mutateTaskWithReview } from "../lib/workload/taskReview";
import { addDays, todayVN } from "../lib/workload/timelineDates";
import { getProjectTimeline } from "../lib/workload/timelineService";
import { approveActivationFixture } from "./helpers/workloadActivationFixture";
import { withReviewTransaction } from "./helpers/workloadReviewFixture";

test("external Task advances through review while forecast stays separate across both planning flags", () =>
  withReviewTransaction(async (tx, f) => {
    const today = todayVN();
    const on = addDays(today, 5);
    const end = addDays(on, 2);
    const deadline = new Date(on + "T12:00:00+07:00");
    const native = await tx.task.update({ where: { id: f.task }, data: { status: "IN_PROGRESS", completedAt: null,
      assigneeId: f.lead, dueDate: deadline, executionParty: "SUPPLIER", externalPartyName: "Local external fixture" } });
    await tx.projectMember.create({ data: { projectId: f.project, userId: f.outsider } });
    const forecast = await approveActivationFixture(tx, { taskId: f.task, authorId: f.lead, approverId: f.admin, on, end });
    const baseline = await resolveAppliedPlanAt(tx, f.task, on);
    assert.ok(baseline && baseline.id !== forecast);
    assert.equal((await resolveApprovedForecastPlanAt(tx, f.task, on))?.label, "PLANNED_NOT_APPLIED");

    const notificationCount = await tx.notification.count({ where: { taskId: f.task } });
    const submit = await mutateTaskWithReview(tx, { id: f.lead }, { taskId: f.task,
      expectedUpdatedAt: native.updatedAt.toISOString(), status: "WAITING_APPROVAL", reviewApproverName: "Test reviewer",
      data: { result: "Submitted work" } });
    assert.ok(submit.ok);
    const waiting = await tx.task.findUniqueOrThrow({ where: { id: f.task } });
    assert.equal(waiting.completedAt, null);
    assert.equal(waiting.status, "WAITING_APPROVAL");
    const deny = await mutateTaskWithReview(tx, { id: f.outsider }, { taskId: f.task,
      expectedUpdatedAt: waiting.updatedAt.toISOString(), status: "DONE", data: {} });
    assert.equal(deny.ok, false);
    assert.deepEqual(await tx.task.findUniqueOrThrow({ where: { id: f.task } }), waiting);
    const requests = await mutateTaskWithReview(tx, { id: f.admin }, { taskId: f.task,
      expectedUpdatedAt: waiting.updatedAt.toISOString(), status: "CHANGES_REQUESTED", data: {} });
    assert.ok(requests.ok);

    process.env.WORKLOAD_PLANNING_ENABLED = "false";
    const stageA = await getProjectTimeline(tx, { id: f.lead }, { projectId: f.project, from: today, to: end });
    assert.ok(stageA.ok);
    assert.equal(stageA.data.plans.find(({ taskId }) => taskId === f.task)?.plannedStartOn, null);
    assert.equal((await applyDuePlanningRevisions(tx, { now: new Date(on + "T00:00:00+07:00") })).applied, 0);
    assert.equal((await resolveAppliedPlanAt(tx, f.task, on))?.id, baseline.id);

    process.env.WORKLOAD_PLANNING_ENABLED = "true";
    assert.equal((await applyDuePlanningRevisions(tx, { now: new Date(on + "T00:00:00+07:00") })).applied, 1);
    assert.equal((await resolveAppliedPlanAt(tx, f.task, today))?.id, baseline.id);
    assert.equal((await resolveAppliedPlanAt(tx, f.task, on))?.id, forecast);
    assert.equal(await resolveApprovedForecastPlanAt(tx, f.task, on), null);
    const row = await loadTaskWithOwner(tx, f.task);
    const planning = await readTaskPlanning(tx, { id: f.lead }, f.task, new Date(on + "T00:10:00+07:00"));
    assert.ok(row && planning.ok);
    assert.equal(planning.value.taskId, row.id);
    assert.equal(planning.value.plannedEndOn, end);
    assert.equal(row.status, "CHANGES_REQUESTED");
    assert.equal(row.executionParty, "SUPPLIER");
    assert.equal(row.assigneeId, f.lead);
    assert.deepEqual(row.dueDate, deadline);
    assert.deepEqual((await tx.taskReviewTransition.findMany({ where: { taskId: f.task }, orderBy: { recordedAt: "asc" },
      select: { toStatus: true } })).map(({ toStatus }) => toStatus).slice(-2), ["WAITING_APPROVAL", "CHANGES_REQUESTED"]);
    assert.equal(await tx.notification.count({ where: { taskId: f.task } }), notificationCount);
  }));
