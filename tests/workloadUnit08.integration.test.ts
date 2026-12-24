import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { daysUntil, isOverdue } from "../lib/dates";
import { assertTaskAccess } from "../lib/taskAccess";
import { validTaskTimeRange } from "../lib/taskTimeRange";
import { saveMilestoneConstraintTx } from "../lib/workload/milestoneConstraints";
import { getProjectTimeline, previewOrSaveTaskPlan, publishCalendarStageA } from "../lib/workload/timelineService";
import { applyTimelineTemplate, deleteTimelineTemplate, previewTimelineTemplate, saveTimelineTemplate } from "../lib/workload/timelineTemplates";
import { assertWorkloadDatabaseIdentity, createWorkloadTestDb, withWorkloadUserFixture, workloadFixtureFingerprint } from "./helpers/workloadTestDb";

test("the existing deadline reminder sees a date-only commitment on the same Vietnam day", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-20T01:00:00Z") });
  const dueDate = new Date("2026-11-19T17:00:00Z");
  assert.equal(daysUntil(dueDate), 0);
  assert.equal(isOverdue(dueDate), false);
  t.mock.timers.setTime(new Date("2026-11-20T17:00:00Z").valueOf());
  assert.equal(daysUntil(dueDate), -1);
  assert.equal(isOverdue(dueDate), true);
});

test("native CRM access cannot put a client-owned task in the Stage A project timeline", async (t) => {
  for (const [key, value] of Object.entries({ CRM_ENABLED: "true", WORKLOAD_ENABLED: "true", WORKLOAD_PLANNING_ENABLED: "false" })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const db = await createWorkloadTestDb();
  const clientId = randomUUID();
  const taskId = randomUUID();
  try {
    await withWorkloadUserFixture(db, async (user) => {
      const { actor, task } = await db.$transaction(async (tx) => {
        await assertWorkloadDatabaseIdentity(tx);
        const actor = await tx.user.update({ where: { id: user.id }, data: { role: "ADMIN" }, select: { id: true, role: true } });
        await tx.client.create({ data: { id: clientId, name: "WL08 client " + clientId } });
        const task = await tx.task.create({ data: { id: taskId, clientId, creatorId: user.id, title: "CRM task fixture" } });
        return { actor, task };
      });
      try {
        assert.ok("task" in await assertTaskAccess(db, actor, taskId, "EDIT"));
        const result = await previewOrSaveTaskPlan(db, actor, {
          taskId, expectedPlanningVersion: 0, expectedTaskUpdatedAt: task.updatedAt.toISOString(),
          plannedStartOn: "2026-11-18", plannedEndOn: "2026-11-20", groupId: null,
        }, true);
        assert.ok(!result.ok && result.code === "FORBIDDEN");
        assert.deepEqual(await db.task.findUniqueOrThrow({ where: { id: taskId } }), task);
      } finally {
        await db.$transaction(async (tx) => {
          await assertWorkloadDatabaseIdentity(tx);
          await tx.task.delete({ where: { id: taskId, clientId } });
          await tx.client.delete({ where: { id: clientId } });
        });
      }
    });
  } finally {
    await db.$disconnect();
  }
});

test("Stage A uses current source rights and preserves tasks, selected keys and audit across denied or stale operations", async (t) => {
  for (const [key, value] of Object.entries({ WORKLOAD_ENABLED: "true", WORKLOAD_PLANNING_ENABLED: "false" })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const db = await createWorkloadTestDb();
  const owner = { id: randomUUID() };
  const member = { id: randomUUID() };
  const outsider = { id: randomUUID(), role: "ADMIN", grants: ["ALL"] };
  const sourceId = randomUUID();
  const targetId = randomUUID();
  const projectIds = [sourceId, targetId];
  const users = [owner.id, member.id, outsider.id];
  const baseline = async () => workloadFixtureFingerprint(await db.task.findMany({
    where: { OR: [{ projectId: null }, { projectId: { notIn: projectIds } }] }, orderBy: { id: "asc" },
    select: { id: true, projectId: true, planningVersion: true, updatedAt: true, dueDate: true },
  }));
  try {
    const prior = await baseline();
    const fixture = await db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      await tx.user.createMany({ data: users.map((id) => ({
        id, email: id + "@test.invalid", name: "WL08 fixture", passwordHash: "unused", role: id === owner.id ? "ADMIN" : "MEMBER",
      })) });
      await tx.project.createMany({ data: projectIds.map((id) => ({
        id, category: "INTERNAL", ownerId: owner.id, name: "WL08 template fixture", executionStartAt: new Date("2026-11-20"),
      })) });
      await tx.projectMember.create({ data: { userId: member.id, projectId: targetId } });
      const tasks = await Promise.all(["Set up", "Deliver", "Follow up"].map((title, index) =>
        tx.task.create({ data: { projectId: sourceId, creatorId: owner.id, title,
          plannedStartOn: new Date(Date.UTC(2026, 10, 19 + index)), plannedEndOn: new Date(Date.UTC(2026, 10, 19 + index)),
        } }),
      ));
      const target = await tx.task.create({ data: {
        projectId: targetId, creatorId: member.id, title: "New native task",
        startDate: new Date("2026-11-20T02:00:00Z"), dueDate: new Date("2026-11-20T10:00:00Z"),
      } });
      const milestone = await tx.projectMilestone.create({ data: {
        title: "Contractual milestone", projectId: targetId, onDate: new Date("2026-11-24"), isFixed: true,
      } });
      return { target, tasks, milestone };
    });
    const calendar = { projectId: targetId, effectiveFrom: "2026-11-01", weekdays: [1, 2, 3, 4, 5], exceptions: [] };
    assert.ok((await publishCalendarStageA(db, owner, calendar)).ok);
    const projectDigest = async () => workloadFixtureFingerprint(await Promise.all([
      db.task.findMany({ where: { projectId: targetId }, orderBy: { id: "asc" } }),
      db.taskTimelineGroup.findMany({ where: { projectId: targetId }, orderBy: { id: "asc" } }),
      db.projectMilestone.findMany({ where: { projectId: targetId }, orderBy: { id: "asc" } }),
      db.taskDependency.findMany({ where: { successor: { projectId: targetId } }, orderBy: { id: "asc" } }),
      db.timelineAudit.findMany({ where: { projectId: targetId }, orderBy: { id: "asc" } }),
    ]));

    const templateInput = { projectId: sourceId, name: "WL08 template", kind: "GALA" as const, shared: false };
    const template = await saveTimelineTemplate(db, owner, templateInput);
    assert.ok(template.ok);
    const previewInput = { projectId: targetId, templateId: template.data.id, eventDate: "2026-11-27" };
    assert.equal((await previewTimelineTemplate(db, member, previewInput)).ok, false);
    const shared = await saveTimelineTemplate(db, owner, {
      ...templateInput, id: template.data.id, expectedVersion: template.data.version, shared: true,
    });
    assert.ok(shared.ok);
    const original = await projectDigest();
    const constraint = { taskId: fixture.target.id, milestoneId: fixture.milestone.id, relation: "ON_OR_BEFORE", boundary: "FINISH" } as const;
    const unauthorized = await db.$transaction((tx) => saveMilestoneConstraintTx(tx, outsider, constraint));
    assert.ok(!unauthorized.ok && unauthorized.code === "FORBIDDEN");
    assert.equal((await getProjectTimeline(db, outsider, { projectId: targetId, from: "2026-11-01", to: "2026-11-30" })).ok, false);
    const stalePlan = await previewOrSaveTaskPlan(db, member, {
      taskId: fixture.target.id, expectedPlanningVersion: 0, expectedTaskUpdatedAt: "2026-11-01T02:00:00.000Z",
      plannedStartOn: "2026-11-18", plannedEndOn: "2026-11-20", groupId: null,
    }, true);
    assert.ok(!stalePlan.ok && stalePlan.code === "STALE");
    const preview = await previewTimelineTemplate(db, member, previewInput);
    assert.ok(preview.ok);
    const command = {
      ...previewInput, requestId: randomUUID(), templateVersion: preview.data.templateVersion,
      calendarFingerprint: preview.data.calendarFingerprint, taskKeys: [fixture.tasks[1].id],
    };
    assert.equal((await applyTimelineTemplate(db, outsider, command)).ok, false);
    assert.deepEqual(await projectDigest(), original);

    const [applied, replay] = await Promise.all([applyTimelineTemplate(db, member, command), applyTimelineTemplate(db, member, command)]);
    assert.ok(applied.ok && replay.ok);
    assert.equal(applied.data.createdTaskIds.length, 1);
    assert.deepEqual(replay.data.createdTaskIds, applied.data.createdTaskIds);
    const copied = await db.task.findUniqueOrThrow({ where: { id: applied.data.createdTaskIds[0] } });
    assert.equal(copied.title, "Deliver");
    assert.equal(copied.plannedStartOn?.toISOString().slice(0, 10), previewInput.eventDate);
    const audits = await db.timelineAudit.findMany({ where: { projectId: targetId, actorId: member.id } });
    assert.equal(audits.length, 1);
    assert.deepEqual(Object.keys(audits[0].after as object).sort(), ["createdTaskIds", "eventDate", "payload", "templateId", "templateVersion"]);
    const appliedDigest = await projectDigest();
    const updated = await saveTimelineTemplate(db, owner, {
      ...templateInput, name: "Changed after copy", id: template.data.id, expectedVersion: shared.data.version,
    });
    assert.ok(updated.ok);
    assert.ok((await deleteTimelineTemplate(db, owner, { id: template.data.id, expectedVersion: updated.data.version })).ok);
    assert.equal(await projectDigest(), appliedDigest);
    assert.equal(await baseline(), prior);
    assert.ok(validTaskTimeRange(fixture.target.startDate, fixture.target.dueDate));
    assert.equal(validTaskTimeRange(fixture.target.startDate, new Date("2026-11-21T10:00:00Z")), false);
  } finally {
    try {
      await db.$transaction(async (tx) => {
        await assertWorkloadDatabaseIdentity(tx);
        await tx.timelineTemplate.deleteMany({ where: { ownerId: owner.id } });
        await tx.timelineAudit.deleteMany({ where: { OR: [{ projectId: { in: projectIds } }, { actorId: { in: users } }] } });
        await tx.project.deleteMany({ where: { id: { in: projectIds } } });
        await tx.user.deleteMany({ where: { id: { in: users } } });
      });
    } finally {
      await db.$disconnect();
    }
  }
});
