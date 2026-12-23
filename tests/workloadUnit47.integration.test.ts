import { loadCompanyWorkloadInputs } from "../lib/workload/loadData";
import { recordNewTaskRevisionsTx } from "../lib/workload/revisionBootstrap";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { addSubtask, applyTaskTemplate, getTaskSteps } from "../lib/workload/taskStepsService";
import { assertWorkloadDatabaseIdentity, createWorkloadTestDb } from "./helpers/workloadTestDb";

test("adding and applying steps preserves parent schedule and gives exactly one audit per request", async () => {
  const db = await createWorkloadTestDb();
  const [owner, member, outsider, projectId, parentId, groupId, templateId] = Array.from({ length: 7 }, () => randomUUID());
  const users = [owner, member, outsider];
  const [bootstrapId, programId, clientId, crmTaskId] = Array.from({ length: 4 }, () => randomUUID());
  const oldEnabled = process.env.WORKLOAD_ENABLED;
  const oldPlanning = process.env.WORKLOAD_PLANNING_ENABLED;
  process.env.WORKLOAD_ENABLED = "true";
  process.env.WORKLOAD_PLANNING_ENABLED = "true";
  const input = { taskId: parentId, templateId, templateVersion: 1, stepKeys: ["one", "two"], assignees: { one: member } };
  const dueDate = new Date("2026-12-11T10:00:00Z");
  try {
    const locks = await db.workloadPeriodLock.findMany({ orderBy: { month: "asc" }, select: { openedAuditId: true } });
    await db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      await tx.revisionBootstrapRun.create({ data: {
        id: bootstrapId, sourceCommit: bootstrapId, cutoverAt: new Date(), status: "COMPLETE",
        checksum: "0".repeat(64), counts: { tasks: 0, revisions: 0, unplanned: 0, withoutAuditedStart: 0, withAuditedStart: 0 },
      } });
      await tx.user.createMany({ data: users.map((id) => ({ id, email: id + "@test.invalid", name: "wl-47", passwordHash: "unused" })) });
      await tx.project.create({ data: { id: projectId, ownerId: owner, name: "wl-47",
        members: { create: [owner, member].map((userId) => ({ userId })) },
      } });
      await tx.taskTimelineGroup.create({ data: { id: groupId, projectId, name: "Phase", kind: "PHASE" } });
      const parent = await tx.task.create({ data: {
        id: parentId, creatorId: owner, projectId, assigneeId: owner, title: "Parent", timelineGroupId: groupId,
        createdAt: new Date("2026-12-08"), dueDate, plannedStartOn: new Date("2026-12-08"), plannedEndOn: new Date("2026-12-11"),
      } });
      await recordNewTaskRevisionsTx(tx, [parent]);
      await tx.workloadProgram.create({ data: { id: programId, canonicalKey: "wl-47:" + programId } });
      await tx.sourceBinding.create({ data: {
        kind: "PROJECT", sourceId: projectId, programId, phase: "DELIVERY", layer: "CONFIRMED",
        effectiveFrom: new Date("2026-12-01"),
      } });
      await tx.client.create({ data: { id: clientId, name: "wl-47:" + clientId } });
      await tx.task.create({ data: { id: crmTaskId, clientId, title: "CRM", creatorId: owner } });
      await tx.workCalendarVersion.create({ data: {
        projectId, effectiveFrom: new Date("2026-12-01"), version: 1, weekdays: [1, 2, 3, 4, 5],
        exceptions: [],
      } });
      await tx.taskStepTemplate.create({ data: { id: templateId, ownerId: owner, name: "Template", steps: { create: [
        { key: "one", title: "One", sortOrder: 0, dueOffset: 1 },
        { key: "two", title: "Two", sortOrder: 1 },
      ] } } });
    });
    const actor = { id: owner };
    const readLoad = () => loadCompanyWorkloadInputs(db, actor, {
      from: "2026-12-08", to: "2026-12-11", asOf: new Date("2026-12-11"), programIds: [programId], prepareOfficial: false,
    });
    const before = await readLoad();
    assert.ok(before.ok);
    assert.ok(before.taskDays.some((day) => day.taskId === parentId && day.planned));
    assert.equal((await addSubtask(db, actor, { parentTaskId: crmTaskId, title: "Denied CRM" })).ok, false);
    assert.equal((await applyTaskTemplate(db, actor, { ...input, taskId: crmTaskId })).ok, false);
    assert.equal((await getTaskSteps(db, { id: outsider }, parentId)).ok, false);
    assert.equal((await addSubtask(db, { id: outsider }, { parentTaskId: parentId, title: "Denied" })).ok, false);
    const manual = await addSubtask(db, actor, { parentTaskId: parentId, title: "Manual" });
    assert.ok(manual.ok);
    assert.equal((await addSubtask(db, actor, { parentTaskId: manual.data.taskId, title: "Too deep" })).ok, false);
    assert.equal((await applyTaskTemplate(db, actor, { ...input, taskId: manual.data.taskId })).ok, false);
    assert.equal((await applyTaskTemplate(db, actor, { ...input, assignees: { one: outsider } })).ok, false);
    const stale = await applyTaskTemplate(db, actor, { ...input, templateVersion: 2 });
    assert.ok(!stale.ok && stale.code === "STALE");
    const applied = await applyTaskTemplate(db, actor, input);
    assert.ok(applied.ok);
    assert.deepEqual(applied.data.subtasks.map(({ title, assigneeId, dueOn }) => [title, assigneeId, dueOn]), [
      ["Manual", owner, null], ["One", member, "2026-12-11"], ["Two", owner, null],
    ]);
    assert.deepEqual(await applyTaskTemplate(db, actor, input), applied);
    const steps = await db.task.findMany({ where: { parentTaskId: parentId } });
    assert.equal(steps.length, 3);
    assert.ok(steps.every((task) => task.projectId === projectId && task.timelineGroupId === groupId &&
      task.planningVersion === 0 && task.plannedStartOn === null && task.plannedEndOn === null));
    const revisions = await db.taskPlanRevision.findMany({ where: { taskId: { in: steps.map(({ id }) => id) } } });
    assert.equal(revisions.length, 3);
    assert.ok(revisions.every((row) => row.provenance === "NEW_TASK" && row.status === "APPLIED" &&
      row.plannedStartOn === null && row.plannedEndOn === null));
    assert.deepEqual(await db.workloadPeriodLock.findMany({ orderBy: { month: "asc" }, select: { openedAuditId: true } }), locks);
    const after = await readLoad();
    assert.ok(after.ok);
    assert.deepEqual(after.taskDays.filter((day) => day.planned), before.taskDays.filter((day) => day.planned));
    const parent = await db.task.findUniqueOrThrow({ where: { id: parentId } });
    assert.equal(parent.shellFrom, null);
    assert.deepEqual(parent.dueDate, dueDate);
    const audits = await db.workloadAudit.findMany({ where: { entityId: parentId, entityType: "TASK_STEPS" }, orderBy: { createdAt: "asc" } });
    assert.equal(audits.length, 2);
    const payloads = audits.map((row) => row.after as { sequence: number; openLockIds: string[]; eventType: string; stepIds: string[] })
      .sort((a, b) => a.sequence - b.sequence);
    assert.deepEqual(payloads.map(({ sequence, eventType, stepIds }) => [sequence, eventType, stepIds.length]),
      [[1, "STEP_ADDED", 1], [2, "STEP_ADDED", 2]]);
    for (const payload of payloads) assert.deepEqual(payload.openLockIds, locks.map(({ openedAuditId }) => openedAuditId));
  } finally {
    try {
      await db.$transaction(async (tx) => {
        await assertWorkloadDatabaseIdentity(tx);
        await tx.workloadAudit.deleteMany({ where: { entityId: parentId, actorId: owner } });
        await tx.taskPlanRevision.deleteMany({ where: { OR: [{ taskId: parentId }, { task: { parentTaskId: parentId } }] } });
        await tx.task.deleteMany({ where: { id: crmTaskId, clientId } });
        await tx.client.deleteMany({ where: { id: clientId } });
        await tx.sourceBinding.deleteMany({ where: { programId, sourceId: projectId } });
        await tx.workloadProgram.deleteMany({ where: { id: programId } });
        await tx.project.deleteMany({ where: { id: projectId } });
        await tx.taskStepTemplate.deleteMany({ where: { id: templateId, ownerId: owner } });
        await tx.revisionBootstrapRun.deleteMany({ where: { id: bootstrapId, sourceCommit: bootstrapId } });
        await tx.user.deleteMany({ where: { id: { in: users } } });
      });
    } finally {
      if (oldEnabled === undefined) delete process.env.WORKLOAD_ENABLED;
      else process.env.WORKLOAD_ENABLED = oldEnabled;
      if (oldPlanning === undefined) delete process.env.WORKLOAD_PLANNING_ENABLED;
      else process.env.WORKLOAD_PLANNING_ENABLED = oldPlanning;
      await db.$disconnect();
    }
  }
});
