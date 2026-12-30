import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";
import {
  applyTimelineTemplate, deleteTimelineTemplate, listTimelineTemplates, previewTimelineTemplate, saveTimelineTemplate,
} from "../lib/workload/timelineTemplates";
import { publishCalendarStageA } from "../lib/workload/timelineService";
import { assertWorkloadDatabaseIdentity, createWorkloadTestDb, withWorkloadUserFixture, workloadFixtureFingerprint } from "./helpers/workloadTestDb";

function failOnSecondTask(db: PrismaClient) {
  let creates = 0;
  const failure = new Error("Forced failure after first task");
  const failingDb = {
    $transaction: <T>(work: (tx: Prisma.TransactionClient) => Promise<T>) => db.$transaction(async (tx) => {
      const fixtureTx = new Proxy(tx, { get(target, key) {
        if (key !== "task") return Reflect.get(target, key, target);
        return new Proxy(tx.task, { get(delegate, method) {
          if (method !== "create") return Reflect.get(delegate, method, delegate);
          return (args: Parameters<typeof tx.task.create>[0]) => {
            if (++creates === 2) throw failure;
            return tx.task.create(args);
          };
        } });
      } });
      return work(fixtureTx);
    }),
  } as PrismaClient;
  return { failingDb, failure, attempts: () => creates };
}

test("W-55 templates enforce privacy, generate independent tasks atomically, and handle retries", async (t) => {
  const enabled = process.env.WORKLOAD_ENABLED, planning = process.env.WORKLOAD_PLANNING_ENABLED;
  process.env.WORKLOAD_ENABLED = "true";
  process.env.WORKLOAD_PLANNING_ENABLED = "false";
  t.after(() => {
    for (const [key, value] of [["WORKLOAD_ENABLED", enabled], ["WORKLOAD_PLANNING_ENABLED", planning]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const db = await createWorkloadTestDb();
  const sourceId = randomUUID(), targetId = randomUUID(), otherId = randomUUID();
  try {
    await withWorkloadUserFixture(db, async (owner) => {
      await withWorkloadUserFixture(db, async (admin) => {
        await withWorkloadUserFixture(db, async (member) => {
          const created = await db.$transaction(async (tx) => {
            await assertWorkloadDatabaseIdentity(tx);
            await tx.user.update({ where: { id: admin.id }, data: { role: "ADMIN" } });
            await tx.project.createMany({ data: [
              { id: sourceId, name: "Source", ownerId: owner.id, category: "INTERNAL", executionStartAt: new Date("2026-11-17") },
              { id: targetId, name: "Target", ownerId: admin.id, category: "INTERNAL" },
              { id: otherId, name: "Other", ownerId: admin.id, category: "INTERNAL" },
            ] });
            await tx.projectMember.createMany({ data: [
              { projectId: sourceId, userId: owner.id },
              { projectId: targetId, userId: member.id },
            ] });
            const parent = await tx.taskTimelineGroup.create({ data: { projectId: sourceId, kind: "PHASE", name: "Delivery" } });
            const child = await tx.taskTimelineGroup.create({ data: { projectId: sourceId, kind: "SCOPE", parentId: parent.id, name: "On site" } });
            await tx.taskTimelineGroup.create({ data: { projectId: targetId, kind: "PHASE", name: "Delivery" } });
            const a = await tx.task.create({ data: { creatorId: owner.id, projectId: sourceId, title: "Setup",
              timelineGroupId: child.id, plannedStartOn: new Date("2026-11-16"), plannedEndOn: new Date("2026-11-17") } });
            const b = await tx.task.create({ data: { creatorId: owner.id, projectId: sourceId, title: "Event",
              timelineGroupId: child.id, plannedStartOn: new Date("2026-11-17"), plannedEndOn: new Date("2026-11-17") } });
            const c = await tx.task.create({ data: { creatorId: owner.id, projectId: sourceId, title: "Follow-up",
              plannedStartOn: new Date("2026-11-18"), plannedEndOn: new Date("2026-11-18") } });
            await tx.task.create({ data: { creatorId: owner.id, projectId: sourceId, title: "Unplanned" } });
            const calendar = await tx.workCalendarVersion.create({ data: { projectId: sourceId, effectiveFrom: new Date("2026-11-01"),
              weekdays: [1, 2, 3, 4, 5], exceptions: [], version: 1 } });
            await tx.taskDependency.createMany({ data: [
              { predecessorId: a.id, successorId: b.id, type: "FS", calendarVersionId: calendar.id },
              { predecessorId: b.id, successorId: c.id, type: "FS", calendarVersionId: calendar.id },
            ] });
            return { a, b, c };
          });
          const counts = async () => Promise.all([
            db.task.count({ where: { projectId: targetId } }),
            db.taskTimelineGroup.count({ where: { projectId: targetId } }),
            db.projectMilestone.count({ where: { projectId: targetId } }),
            db.taskDependency.count({ where: { successor: { projectId: targetId } } }),
            db.timelineAudit.count({ where: { projectId: targetId } }),
          ]);
          const originalSource = async () => workloadFixtureFingerprint(await db.task.findMany({
            where: { projectId: sourceId }, orderBy: { id: "asc" },
          }));
          try {
            const sourceFingerprint = await originalSource();
            const cal = { projectId: targetId, effectiveFrom: "2026-11-01", weekdays: [1, 2, 3, 4, 5],
              exceptions: [{ date: "2026-11-27", working: false, label: "Holiday fixture" }] };
            assert.ok((await publishCalendarStageA(db, admin, cal)).ok);
            const data = { projectId: sourceId, name: "Fixture template", kind: "GALA" as const, shared: false };
            assert.equal((await saveTimelineTemplate(db, member, data)).ok, false);
            const draftTemplate = await saveTimelineTemplate(db, owner, data);
            assert.ok(draftTemplate.ok);
            const { id, version } = draftTemplate.data;
            assert.equal(draftTemplate.data.shared, false);
            assert.equal(draftTemplate.data.taskCount, 3);
            const previewInput = { projectId: targetId, templateId: id, eventDate: "2026-11-29" };
            const listed = await listTimelineTemplates(db, member);
            assert.ok(listed.ok && !listed.data.some((template) => template.id === id));
            assert.equal((await previewTimelineTemplate(db, member, previewInput)).ok, false);
            assert.equal((await previewTimelineTemplate(db, admin, previewInput)).ok, false);
            assert.equal((await saveTimelineTemplate(db, member, { ...data, id, expectedVersion: version, shared: true })).ok, false);
            const shared = await saveTimelineTemplate(db, owner, { ...data, id, expectedVersion: version, shared: true });
            assert.ok(shared.ok);
            const before = await counts();
            const preview = await previewTimelineTemplate(db, member, previewInput);
            assert.ok(preview.ok);
            assert.deepEqual(await counts(), before);
            const setup = preview.data.tasks.find((task) => task.key === created.a.id);
            assert.equal(setup?.plannedStartOn, "2026-11-26");
            assert.equal(setup?.plannedEndOn, "2026-11-29");
            assert.deepEqual(preview.data.reusedGroupNames, ["Delivery"]);
            const noCalendar = await previewTimelineTemplate(db, admin, { ...previewInput, projectId: otherId });
            assert.ok(!noCalendar.ok && noCalendar.code === "UNAVAILABLE");
            const command = {
              ...previewInput, requestId: randomUUID(), templateVersion: preview.data.templateVersion,
              calendarFingerprint: preview.data.calendarFingerprint, taskKeys: [created.a.id, created.b.id],
            };
            assert.equal((await applyTimelineTemplate(db, owner, command)).ok, false);
            const staleVersion = await applyTimelineTemplate(db, member, { ...command, templateVersion: version });
            assert.ok(!staleVersion.ok && staleVersion.code === "STALE");
            assert.deepEqual(await counts(), before);
            assert.ok((await publishCalendarStageA(db, admin, cal)).ok);
            const staleCalendar = await applyTimelineTemplate(db, member, command);
            assert.ok(!staleCalendar.ok && staleCalendar.code === "STALE");
            const fresh = await previewTimelineTemplate(db, member, previewInput);
            assert.ok(fresh.ok);
            const apply = { ...command, calendarFingerprint: fresh.data.calendarFingerprint };
            const beforeFailure = await counts();
            const forced = failOnSecondTask(db);
            await assert.rejects(applyTimelineTemplate(forced.failingDb, member, apply), (error) => error === forced.failure);
            assert.equal(forced.attempts(), 2);
            assert.deepEqual(await counts(), beforeFailure);

            const [first, duplicate] = await Promise.all([applyTimelineTemplate(db, member, apply), applyTimelineTemplate(db, member, apply)]);
            assert.ok(first.ok && duplicate.ok);
            assert.deepEqual(duplicate.data.createdTaskIds, first.data.createdTaskIds);
            const changedPayload = await applyTimelineTemplate(db, member, { ...apply, taskKeys: [created.c.id] });
            assert.ok(!changedPayload.ok && changedPayload.code === "INVALID");
            const after = await counts();
            assert.deepEqual(after, [2, 2, 1, 1, beforeFailure[4] + 1]);
            const anchor = await db.projectMilestone.findFirstOrThrow({ where: { projectId: targetId, isEventDay: true } });
            assert.ok(anchor.isFixed);
            assert.equal(anchor.onDate.toISOString().slice(0, 10), previewInput.eventDate);
            assert.equal((await deleteTimelineTemplate(db, member, { id, expectedVersion: shared.data.version })).ok, false);
            assert.equal((await deleteTimelineTemplate(db, admin, { id, expectedVersion: shared.data.version })).ok, true);
            assert.deepEqual(await counts(), after);
            assert.equal(await originalSource(), sourceFingerprint);
          } finally {
            await db.$transaction(async (tx) => {
              await assertWorkloadDatabaseIdentity(tx);
              await tx.timelineTemplate.deleteMany({ where: { ownerId: owner.id } });
              await tx.timelineAudit.deleteMany({ where: { projectId: { in: [sourceId, targetId, otherId] } } });
              await tx.project.deleteMany({ where: { id: { in: [sourceId, targetId, otherId] } } });
            });
          }
        });
      });
    });
  } finally {
    await db.$disconnect();
  }
});
