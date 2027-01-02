import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import type { PrismaClient } from "@prisma/client";
import ts from "typescript";
import { notifyParentIfStepsDone, notifyStepAssignees } from "../lib/workload/stepNotifications";
import { addSubtask, applyTaskTemplate, setStepParent } from "../lib/workload/taskStepsService";
import { addDays, todayVN } from "../lib/workload/timelineDates";
import { createWorkloadTestDb } from "./helpers/workloadTestDb";

function loadModule<T>(file: string, overrides: Record<string, unknown>, globals: Record<string, unknown> = {}): T {
  const filename = resolve(file);
  const compiled = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loaded = { exports: {} };
  const load = createRequire(filename);
  runInNewContext(compiled, {
    module: loaded, exports: loaded.exports, process, console, Date, Response, setTimeout, ...globals,
    require: (name: string) => name in overrides ? overrides[name] : load(name.startsWith("@/") ? resolve(name.slice(2)) : name),
  }, { filename });
  return loaded.exports as T;
}

function notificationHarness(db: PrismaClient) {
  const deferred: (() => Promise<void>)[] = [];
  const pushes: string[][] = [];
  const after = (callback: () => Promise<void>) => { deferred.push(callback); };
  const push = async (ids: string[]) => { pushes.push([...ids]); };
  const notifications = loadModule<typeof import("../lib/notify")>("lib/notify.ts", {
    "@/lib/prisma": { prisma: db }, "next/server": { after }, "@/lib/webPush": { deliverPush: push },
  });
  return { notifications, deferred, after, push, pushes };
}

test("bell notifications dedupe concurrent inserts and follow real task actions and digest", async () => {
  const db = await createWorkloadTestDb();
  const [admin, parentPic, staff, replacement, outsider, projectId] = Array.from({ length: 6 }, () => randomUUID());
  const users = [admin, parentPic, staff, replacement, outsider];
  const actor = { id: admin, role: "ADMIN", name: "wl-56" };
  const flags = {
    WORKLOAD_ENABLED: "true", WORKLOAD_PLANNING_ENABLED: "false", CRM_ENABLED: "false", MEETINGS_ENABLED: "false", CRON_SECRET: randomUUID(),
  };
  const previous = new Map(Object.keys(flags).map((key) => [key, process.env[key]]));
  Object.assign(process.env, flags);
  const h = notificationHarness(db);
  const { notify } = h.notifications;
  const actions = loadModule<typeof import("../app/actions/tasks")>("app/actions/tasks.ts", {
    "@/lib/prisma": { prisma: db }, "@/lib/auth": { requireUser: async () => actor }, "@/lib/notify": h.notifications,
    "next/cache": { revalidatePath: () => undefined }, "next/headers": {},
    "next/server": { after: h.after }, "@/lib/driveStorage": {}, "@/lib/taskCreationUploads": {},
    "@/lib/projectChatMessage": { hasProjectChat: () => false, sendProjectChat: () => assert.fail("Unexpected Google Chat") },
  });
  const createTask = (title: string, assigneeId: string, extra = {}) => db.task.create({
    data: { id: randomUUID(), projectId, title, creatorId: admin, assigneeId, ...extra },
  });
  try {
    await db.$transaction(async (tx) => {
      await tx.user.createMany({ data: users.map((id) => ({
        id, email: id + "@test.invalid", passwordHash: "unused", name: "wl-56 fixture", role: id === admin ? "ADMIN" : "USER",
      })) });
      await tx.project.create({ data: { id: projectId, ownerId: admin, name: "wl-56 fixture" } });
      await tx.projectMember.createMany({ data: users.filter((id) => id !== outsider).map((userId) => ({ projectId, userId })) });
    });
    const rows = (criteria: { taskId?: string; type?: string; userId?: string } = {}) =>
      db.notification.findMany({ where: { projectId, ...criteria } });
    const message = { projectId, type: "TASK_UPDATED" as const, message: "Local race" };
    const dedupeKey = (userId: string) => "fixture:" + projectId + ":" + userId;
    await Promise.all([notify([parentPic, outsider], { ...message, dedupeKey }), notify([parentPic], { ...message, dedupeKey })]);
    assert.equal((await rows()).length, 1);
    assert.equal(h.deferred.length, 1);
    await h.deferred.shift()!();
    assert.equal(h.pushes.length, 1);
    assert.deepEqual(h.pushes[0], [parentPic]);
    await notify([parentPic, parentPic], message);
    await notify([parentPic], message);
    assert.equal((await rows()).length, 3);
    assert.equal((await rows({ userId: outsider })).length, 0);

    const parent = await createTask("Parent", parentPic);
    const onAssigned = (stepIds: readonly string[], actorId: string) => notifyStepAssignees(db, stepIds, actorId, notify);
    const quick = await addSubtask(db, actor, { parentTaskId: parent.id, title: "Quick step" }, onAssigned);
    assert.ok(quick.ok);
    const quickId = quick.data.taskId;
    const quickNotices = await rows({ taskId: quickId, type: "TASK_ASSIGNED" });
    assert.equal(quickNotices.length, 1);
    assert.equal(quickNotices[0].userId, parentPic);
    assert.match(quickNotices[0].message, /Quick step.*Parent/);
    const template = await db.taskStepTemplate.create({ data: { ownerId: admin, name: "wl-56", steps: { create: [
      { key: "s", title: "Template step", sortOrder: 0 }, { key: "self", title: "Self", sortOrder: 1 },
    ] } } });
    const input = { taskId: parent.id, templateId: template.id, templateVersion: template.version,
      stepKeys: ["s", "self"], assignees: { s: staff, self: admin } };
    const applied = await applyTaskTemplate(db, actor, input, onAssigned);
    assert.ok(applied.ok);
    const assigned = applied.data.subtasks.find(({ title }) => title === "Template step")!;
    const self = applied.data.subtasks.find(({ title }) => title === "Self")!;
    assert.ok((await applyTaskTemplate(db, actor, input, onAssigned)).ok);
    assert.deepEqual((await rows({ taskId: assigned.taskId, type: "TASK_ASSIGNED" })).map(({ userId }) => userId), [staff]);
    assert.equal((await rows({ taskId: self.taskId })).length, 0);
    assert.equal((await rows({ taskId: parent.id })).length, 0);
    assert.equal((await actions.updateTask(assigned.taskId, { assigneeId: replacement })).error, undefined);
    assert.deepEqual((await rows({ taskId: assigned.taskId, type: "TASK_ASSIGNED" })).map(({ userId }) => userId).sort(),
      [staff, replacement].sort());
    const oldTotal = (await rows()).length;
    const extra = await createTask("Attached", staff);
    assert.ok((await setStepParent(db, actor, { taskId: extra.id, parentTaskId: parent.id })).ok);
    assert.equal((await rows()).length, oldTotal);

    await db.task.update({ where: { id: extra.id }, data: { status: "CANCELLED" } });
    await db.task.update({ where: { id: quickId }, data: { creatorId: parentPic, assigneeId: staff } });
    assert.equal((await actions.moveTask(quickId, "IN_PROGRESS", 1)).error, undefined);
    assert.equal((await actions.moveTask(quickId, "DONE", 1)).error, undefined);
    assert.equal((await rows({ taskId: quickId, type: "TASK_COMPLETED" })).length, 0);
    assert.equal((await actions.moveTask(self.taskId, "DONE", 2)).error, undefined);
    assert.equal((await rows({ taskId: parent.id })).length, 0);
    assert.equal((await actions.moveTask(assigned.taskId, "DONE", 3)).error, undefined);
    const completed = await rows({ taskId: parent.id, type: "TASK_UPDATED" });
    assert.deepEqual(completed.map(({ userId, dedupeKey }) => [userId, dedupeKey]), [[parentPic, "steps-done:" + parent.id + ":" + todayVN()]]);
    await notifyParentIfStepsDone(db, [assigned.taskId], notify);
    assert.equal((await rows({ taskId: parent.id, type: "TASK_UPDATED" })).length, 1);

    const reviewParent = await createTask("Review parent", parentPic);
    const waiting = await createTask("Waiting", staff, {
      parentTaskId: reviewParent.id, status: "WAITING_APPROVAL", reviewStartedAt: new Date(), reviewCycleId: randomUUID(),
    });
    assert.equal((await actions.updateTask(waiting.id, { status: "DONE" })).error, undefined);
    assert.equal(await db.taskReviewTransition.count({ where: { taskId: waiting.id, toStatus: "DONE" } }), 1);
    assert.equal((await rows({ taskId: reviewParent.id, type: "TASK_UPDATED" }))[0]?.userId, parentPic);

    // Run the route with the real notification and task queries scoped to this fixture.
    const older = addDays(todayVN(), -3);
    const late = await createTask("Late", staff, { parentTaskId: parent.id, dueDate: new Date(older + "T08:00:00+07:00") });
    const same = await createTask("Same PIC", parentPic, { parentTaskId: parent.id, dueDate: late.dueDate });
    const isolated = {
      project: { findMany: (args: Parameters<PrismaClient["project"]["findMany"]>[0]) =>
        db.project.findMany({ ...args, where: { ...args?.where, id: projectId } }) },
      task: { findMany: (args: Parameters<PrismaClient["task"]["findMany"]>[0]) =>
        db.task.findMany({ ...args, where: { ...args?.where, projectId } }) },
      notification: {
        findMany: db.notification.findMany.bind(db.notification),
        createManyAndReturn: db.notification.createManyAndReturn.bind(db.notification),
        deleteMany: (args: Parameters<PrismaClient["notification"]["deleteMany"]>[0]) =>
          db.notification.deleteMany({ where: { ...args?.where, projectId } }),
      },
    };
    let time = Date.now();
    class DigestClock extends Date {
      constructor(value = time) { super(value); }
      static now() { return time; }
    }
    const route = loadModule<typeof import("../app/api/cron/daily-digest/route")>("app/api/cron/daily-digest/route.ts", {
      "next/server": { after: h.after }, "@/lib/prisma": { prisma: isolated }, "@/lib/notify": h.notifications,
      "@/lib/webPush": { deliverPush: h.push }, "@/lib/projectChatMessage": { hasProjectChat: () => false, sendProjectChat: () => assert.fail() },
      "@/lib/email": { emailAppUrl: () => "http://localhost" },
      "@/lib/workload/approvalReminders": { createApprovalWaitReminders: async () => [], TASK_APPROVAL_WAITING: "TASK_APPROVAL_WAITING" },
      "@/lib/meetingRecapJob": { cleanupMeetingRecaps: async () => ({ stuck: 0, cleaned: 0 }) },
      "@/lib/meetings": { vnDayRange: () => ({ start: new Date(), end: new Date() }) },
    }, { Date: DigestClock });
    const digest = async () => {
      const result = await route.GET(new Request("http://localhost/api/cron/daily-digest", {
        headers: { authorization: "Bearer " + flags.CRON_SECRET },
      }));
      assert.equal(result.status, 200);
    };
    await digest();
    await digest();
    time += 86_400_000;
    await digest();
    const notices = await rows({ taskId: parent.id, type: "DEADLINE_REMINDER" });
    assert.deepEqual(notices.map(({ userId, dedupeKey }) => [userId, dedupeKey]), [[parentPic, "step-late:" + late.id + ":" + older + ":" + parentPic]]);
    assert.equal(notices.some(({ message }) => message.includes(same.title)), false);
    assert.equal((await rows({ taskId: late.id, userId: staff, type: "DEADLINE_REMINDER" })).length, 2);
    await db.task.update({ where: { id: late.id }, data: { dueDate: new Date(addDays(older, 1) + "T08:00:00+07:00") } });
    await digest();
    assert.equal((await rows({ taskId: parent.id, type: "DEADLINE_REMINDER" })).length, 2);
  } finally {
    await db.$transaction(async (tx) => {
      await tx.notification.deleteMany({ where: { projectId, userId: { in: users } } });
      await tx.taskReviewTransition.deleteMany({ where: { task: { projectId } } });
      await tx.workloadAudit.deleteMany({ where: { actorId: { in: users }, entityType: "TASK_STEPS" } });
      await tx.taskPlanRevision.deleteMany({ where: { task: { projectId } } });
      await tx.task.deleteMany({ where: { projectId, parentTaskId: { not: null } } });
      await tx.project.deleteMany({ where: { id: projectId } });
      await tx.taskStepTemplate.deleteMany({ where: { ownerId: admin } });
      await tx.user.deleteMany({ where: { id: { in: users } } });
    });
    await db.$disconnect();
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("a task created inside a Gantt phase lands there at once, also when plans need approval", async () => {
  const db = await createWorkloadTestDb();
  const [admin, projectId, otherProjectId] = Array.from({ length: 3 }, () => randomUUID());
  const keys = ["WORKLOAD_ENABLED", "WORKLOAD_PLANNING_ENABLED"];
  const previous = new Map(keys.map((key) => [key, process.env[key]]));
  for (const key of keys) process.env[key] = "true";
  const h = notificationHarness(db);
  const actions = loadModule<typeof import("../app/actions/tasks")>("app/actions/tasks.ts", {
    "@/lib/prisma": { prisma: db }, "@/lib/auth": { requireUser: async () => ({ id: admin, role: "ADMIN", name: "phase" }) },
    "@/lib/notify": h.notifications, "next/cache": { revalidatePath: () => undefined }, "next/headers": {},
    "next/server": { after: h.after }, "@/lib/driveStorage": {},
    "@/lib/taskCreationUploads": { readStagedTaskFiles: async () => ({ uploads: [], paths: [] }) },
    "@/lib/projectChatMessage": { hasProjectChat: () => false, sendProjectChat: () => assert.fail("Unexpected Google Chat") },
  });
  const create = (title: string, timelineGroupId: string) => {
    const form = new FormData();
    for (const [key, value] of Object.entries({ projectId, title, timelineGroupId })) form.set(key, value);
    return actions.createTask({}, form);
  };
  try {
    await db.user.create({ data: { id: admin, email: admin + "@test.invalid", passwordHash: "unused", name: "phase", role: "ADMIN" } });
    await db.project.createMany({ data: [projectId, otherProjectId].map((id) => ({ id, ownerId: admin, name: "phase fixture" })) });
    const [group, foreign] = await Promise.all([projectId, otherProjectId].map((id) =>
      db.taskTimelineGroup.create({ data: { projectId: id, kind: "PHASE", name: "Phase", sortOrder: 1 } })));
    const made = await create("In phase", group.id);
    assert.equal(made.error, undefined);
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: made.taskId } })).timelineGroupId, group.id);
    assert.ok((await create("Foreign phase", foreign.id)).error);
    assert.equal(await db.task.count({ where: { projectId } }), 1);
  } finally {
    await db.taskPlanRevision.deleteMany({ where: { task: { projectId } } });
    await db.task.deleteMany({ where: { projectId } });
    await db.project.deleteMany({ where: { id: { in: [projectId, otherProjectId] } } });
    await db.user.deleteMany({ where: { id: admin } });
    await db.$disconnect();
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
