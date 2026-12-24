import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { calculateWorkload } from "../lib/workload/engine";
import { loadCompanyWorkloadInputs } from "../lib/workload/loadData";
import { recordNewTaskRevisionsTx } from "../lib/workload/revisionBootstrap";
import { reopenWorkloadPeriod, setPeriodLock } from "../lib/workload/settings";
import { readCompanyTaskAssignments } from "../lib/workload/sources";
import { countOpenTasksByPersonDay, summarizeOpenTasks } from "../lib/workload/taskCounts";
import { saveTaskPlanCoreTx } from "../lib/workload/taskPlan";
import { addSubtask, applyTaskTemplate, deleteTaskWithSteps } from "../lib/workload/taskStepsService";
import { addDays, endOfMonth, startOfMonth, todayVN } from "../lib/workload/timelineDates";
import { getProjectTimeline } from "../lib/workload/timelineService";
import { withReviewTransaction } from "./helpers/workloadReviewFixture";

test("load and open-task counters follow scheduled steps and freeze them at the lock receipt", () =>
  withReviewTransaction(async (tx, ids) => {
    const actor = { id: ids.admin, role: "ADMIN" };
    const today = todayVN();
    const month = startOfMonth(today);
    const beforeToday = addDays(today, -1);
    const from = addDays(today, -2);
    const to = addDays(endOfMonth(today), 2);
    const nextMonth = addDays(endOfMonth(today), 1);
    const type = "STAGE";
    const request = { from, to, asOf: new Date(today + "T12:00:00+07:00"), programIds: [ids.program], prepareOfficial: false };
    const parentId = randomUUID();
    await tx.user.updateMany({
      where: { id: { in: [ids.admin, ids.lead] } }, data: { createdAt: new Date(from) },
    });
    await tx.workloadStaffLevelHistory.createMany({ data: [ids.admin, ids.lead].map((userId) => ({
      userId, level: "AM", startsOn: new Date(from),
    })) });
    await tx.workCalendarVersion.create({ data: {
      projectId: ids.project, version: 1, effectiveFrom: new Date(from), publishedAt: new Date(from),
      weekdays: [1, 2, 3, 4, 5, 6, 7], exceptions: [],
    } });
    await tx.effortTemplateVersion.create({ data: {
      programTypeCode: "GLOBAL", tier: "ANY", workTypeCode: type, role: "LEAD", intensity: "HEAVY",
      startsOn: new Date(from), publishedAt: new Date(from), hoursPerWorkingDay: 2,
    } });
    const parent = await tx.task.create({ data: {
      id: parentId, projectId: ids.project, creatorId: ids.admin, assigneeId: ids.admin, title: "Parent",
      workTypeCode: type, dueDate: new Date(beforeToday), createdAt: new Date(from),
      plannedStartOn: new Date(from), plannedEndOn: new Date(to),
    } });
    await recordNewTaskRevisionsTx(tx, [parent]);
    const staff = async (taskId: string, userId: string) => {
      const revision = await tx.taskPlanRevision.findFirstOrThrow({ where: { taskId, validTo: null, status: "APPLIED" } });
      await tx.taskPlanRevision.update({ where: { id: revision.id }, data: {
        participantsSnapshot: [{ userId, role: "LEAD", intensity: "HEAVY", templateOverrideId: null, overrideReason: null, intervals: [] }],
      } });
    };
    await staff(parentId, ids.admin);
    const template = await tx.taskStepTemplate.create({ data: {
      ownerId: ids.admin, name: "Workload steps", steps: { create: [
        { key: "assigned", title: "Lead step", sortOrder: 0 },
        { key: "fallback", title: "Admin step", sortOrder: 1 },
      ] },
    } });
    const childIds = new Set<string>();
    const read = async (range = request) => {
      const data = await loadCompanyWorkloadInputs(tx, actor, range);
      assert.ok(data.ok, JSON.stringify(data));
      return data;
    };
    const choose = (data: Awaited<ReturnType<typeof read>>, on: string) => data.taskDays
      .filter((row) => row.planned && row.on === on && (row.taskId === parentId || childIds.has(row.taskId)))
      .map((row) => row.taskId).sort();
    const hours = (data: Awaited<ReturnType<typeof read>>, on: string) =>
      calculateWorkload(data).coverageCells.filter((row) => row.on === on)
        .flatMap(({ userId, efforts }) => efforts
          .filter(({ taskId }) => taskId === parentId || childIds.has(taskId))
          .map((effort) => [userId, effort.hours])).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    const initial = await read();
    assert.deepEqual(choose(initial, today), [parentId]);
    assert.deepEqual(hours(initial, today), [[ids.admin, 2]]);
    const applied = await applyTaskTemplate(tx, actor, {
      taskId: parentId, templateId: template.id, templateVersion: template.version,
      stepKeys: ["assigned", "fallback"], assignees: { assigned: ids.lead },
    });
    assert.ok(applied.ok);
    const [lead, admin] = applied.data.subtasks;
    childIds.add(lead.taskId);
    childIds.add(admin.taskId);
    const extra = await addSubtask(tx, actor, { parentTaskId: parentId, title: "Unscheduled throughout" });
    assert.ok(extra.ok);
    childIds.add(extra.data.taskId);
    assert.deepEqual(choose(await read(), today), [parentId]);

    const schedule = async (taskId: string, userId: string, start: string | null) => {
      process.env.WORKLOAD_PLANNING_ENABLED = "false";
      const task = await tx.task.update({ where: { id: taskId }, data: { workTypeCode: type } });
      const result = await saveTaskPlanCoreTx(tx, {
        taskId, expectedPlanningVersion: task.planningVersion, expectedTaskUpdatedAt: task.updatedAt.toISOString(),
        plannedStartOn: start, plannedEndOn: start ? to : null,
      }, actor);
      assert.ok(result.ok, JSON.stringify(result));
      await staff(taskId, userId);
      process.env.WORKLOAD_PLANNING_ENABLED = "true";
    };
    await schedule(lead.taskId, ids.lead, from);
    const one = await read();
    assert.deepEqual(choose(one, beforeToday), [parentId]);
    assert.deepEqual(choose(one, today), [lead.taskId]);
    assert.deepEqual(hours(one, today), [[ids.lead, 2]]);
    await schedule(lead.taskId, ids.lead, null);
    assert.deepEqual(choose(await read(), today), [parentId]);
    await schedule(lead.taskId, ids.lead, from);
    await schedule(admin.taskId, ids.admin, from);
    const two = await read();
    assert.deepEqual(choose(two, today), [lead.taskId, admin.taskId].sort());
    assert.deepEqual(hours(two, today), [[ids.admin, 2], [ids.lead, 2]].sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
    const assignments = await readCompanyTaskAssignments(tx, from, to, today);
    assert.ok(assignments);
    const relevant = assignments.filter(({ id }) => id === parentId || childIds.has(id));
    const administrator = countOpenTasksByPersonDay(relevant, today, today, today).find(({ userId }) => userId === ids.admin);
    assert.equal(administrator?.unplanned, 1);
    assert.deepEqual(administrator?.counts, [{ date: today, count: 1 }]);
    assert.equal(summarizeOpenTasks(relevant, today).overdue, 1);
    const timeline = await getProjectTimeline(tx, actor, { projectId: ids.project, from, to });
    assert.ok(timeline.ok);
    assert.equal(timeline.data.taskSteps.find(({ taskId }) => taskId === parentId)?.stepTotal, 3);

    assert.ok((await setPeriodLock(tx, actor, { month: month.slice(0, 7), reason: "Freeze step load", requestKey: randomUUID() })).ok);
    const lock = await tx.workloadPeriodLock.findUniqueOrThrow({ where: { month: new Date(month) } });
    const frozenRange = { ...request, from: today, to: endOfMonth(today) };
    const frozen = await read(frozenRange);
    assert.ok((await deleteTaskWithSteps(tx, actor, lead.taskId)).ok);
    assert.ok((await deleteTaskWithSteps(tx, actor, admin.taskId)).ok);
    const retained = await read(frozenRange);
    assert.deepEqual(retained.taskDays, frozen.taskDays);
    assert.deepEqual(calculateWorkload(retained), calculateWorkload(frozen));
    assert.deepEqual(choose(await read(), nextMonth), [parentId]);
    assert.equal((await tx.task.findUniqueOrThrow({ where: { id: parentId } })).shellFrom, null);

    assert.ok((await reopenWorkloadPeriod(tx, actor, {
      month: month.slice(0, 7), expectedOpenedAuditId: lock.openedAuditId, reason: "Reopen fixture", requestKey: randomUUID(),
    })).ok);
    assert.deepEqual(choose(await read(), today), [parentId]);
    assert.ok((await setPeriodLock(tx, actor, { month: month.slice(0, 7), reason: "Lock again", requestKey: randomUUID() })).ok);
    const relock = await tx.workloadPeriodLock.findUniqueOrThrow({ where: { month: new Date(month) } });
    assert.notEqual(relock.openedAuditId, lock.openedAuditId);
    assert.deepEqual(choose(await read(), today), [parentId]);
  }));

test("a backdated plan starts the step at its effective day before the current day", () =>
  withReviewTransaction(async (tx, ids) => {
    const today = todayVN();
    const createdOn = addDays(today, -6);
    const start = addDays(today, -3);
    const old = addDays(start, -1);
    const actor = { id: ids.admin };
    const parent = await tx.task.create({ data: {
      projectId: ids.project, creatorId: ids.admin, assigneeId: ids.admin, title: "Earlier workload parent",
      createdAt: new Date(createdOn), plannedStartOn: new Date(createdOn), plannedEndOn: new Date(today),
    } });
    const child = await tx.task.create({ data: {
      projectId: ids.project, creatorId: ids.admin, assigneeId: ids.lead, title: "Earlier step",
      createdAt: new Date(createdOn), parentTaskId: parent.id,
    } });
    await recordNewTaskRevisionsTx(tx, [parent, child]);
    await tx.workloadAudit.create({ data: {
      actorId: ids.admin, kind: "TASK_STEP_ADDED", entityType: "TASK_STEPS", entityId: parent.id, idempotencyKey: randomUUID(),
      after: { eventType: "STEP_ADDED", projectId: ids.project, parentTaskId: parent.id, stepIds: [child.id],
        effectiveOn: createdOn, sequence: 1, shellFromBefore: null, shellFromAfter: null, openLockIds: [],
      },
    } });
    process.env.WORKLOAD_PLANNING_ENABLED = "false";
    const saved = await saveTaskPlanCoreTx(tx, {
      taskId: child.id, expectedPlanningVersion: child.planningVersion, expectedTaskUpdatedAt: child.updatedAt.toISOString(),
      plannedStartOn: start, plannedEndOn: today,
    }, actor);
    assert.ok(saved.ok, JSON.stringify(saved));
    assert.deepEqual((await tx.task.findUniqueOrThrow({ where: { id: parent.id } })).shellFrom, new Date(start));
    process.env.WORKLOAD_PLANNING_ENABLED = "true";
    const loaded = await loadCompanyWorkloadInputs(tx, actor, {
      from: old, to: today, asOf: new Date(), programIds: [ids.program], prepareOfficial: false,
    });
    assert.ok(loaded.ok);
    const at = (on: string) => loaded.taskDays.filter((row) => row.planned && row.on === on).map(({ taskId }) => taskId);
    assert.deepEqual(at(old), [parent.id]);
    assert.deepEqual(at(start), [child.id]);
    assert.deepEqual(at(today), [child.id]);
  }));
