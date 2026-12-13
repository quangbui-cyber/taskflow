import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  deleteDependencyStageA, getProjectTimeline, previewOrSaveTaskPlan,
  publishCalendarStageA, saveDependencyStageA, saveMilestoneStageA,
} from "../lib/workload/timelineService";
import {
  assertWorkloadDatabaseIdentity, createWorkloadTestDb, withWorkloadUserFixture,
  workloadFixtureFingerprint,
} from "./helpers/workloadTestDb";

test("VIEW-01 changes the plan on one native task, retains its commitment, and never moves successors", async (t) => {
  const flags = { WORKLOAD_ENABLED: "true", WORKLOAD_PLANNING_ENABLED: "false" };
  for (const [key, value] of Object.entries(flags)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }

  const db = await createWorkloadTestDb();
  const projectId = randomUUID();
  try {
    await withWorkloadUserFixture(db, async (admin) => {
      const [source, successor] = await db.$transaction(async (tx) => {
        await assertWorkloadDatabaseIdentity(tx);
        await tx.user.update({ where: { id: admin.id }, data: { role: "ADMIN" } });
        await tx.project.create({ data: { id: projectId, ownerId: admin.id, name: "VIEW-01 Settings", category: "INTERNAL" } });
        const source = await tx.task.create({ data: {
          projectId, creatorId: admin.id, title: "Setup", status: "IN_PROGRESS",
          startDate: new Date("2026-11-19T02:00:00Z"), dueDate: new Date("2026-11-19T10:00:00Z"),
        } });
        const successor = await tx.task.create({ data: {
          projectId, creatorId: admin.id, title: "Rehearsal", plannedStartOn: new Date("2026-11-23"), plannedEndOn: new Date("2026-11-23"),
        } });
        return [source, successor];
      });

      const read = () => getProjectTimeline(db, admin, { projectId, from: "2026-11-17", to: "2026-11-25" });
      try {
        const firstRead = await read();
        assert.ok(firstRead.ok);
        assert.equal(firstRead.data.plans.find((plan) => plan.taskId === source.id)?.plannedStartOn, null);

        const calendar = { projectId, effectiveFrom: "2026-11-01", weekdays: [1, 2, 3, 4, 5], exceptions: [] };
        const firstCalendar = await publishCalendarStageA(db, admin, calendar);
        assert.ok(firstCalendar.ok);
        const patch = {
          taskId: source.id, expectedPlanningVersion: 0, expectedTaskUpdatedAt: source.updatedAt.toISOString(),
          plannedStartOn: "2026-11-18", plannedEndOn: "2026-11-20", groupId: null,
        };
        const saved = await previewOrSaveTaskPlan(db, admin, patch, true);
        assert.ok(saved.ok);

        const dependency = { predecessorId: source.id, successorId: successor.id, type: "FS", lagWorkingDays: 0 } as const;
        const created = await saveDependencyStageA(db, admin, dependency);
        assert.ok(created.ok);
        const cycle = await saveDependencyStageA(db, admin, { ...dependency, predecessorId: successor.id, successorId: source.id });
        assert.ok(!cycle.ok && cycle.code === "CYCLE");
        const mondayOpen = await read();
        assert.ok(mondayOpen.ok && !mondayOpen.data.conflicts.some((item) => item.kind === "DEPENDENCY"));

        const holiday = await publishCalendarStageA(db, admin, {
          ...calendar, exceptions: [{ date: "2026-11-23", working: false, label: "Fixture holiday" }],
        });
        assert.ok(holiday.ok && holiday.data.versionId !== firstCalendar.data.versionId);
        const versionPinned = await read();
        assert.ok(versionPinned.ok && !versionPinned.data.conflicts.some((item) => item.kind === "DEPENDENCY"));
        const edited = await saveDependencyStageA(db, admin, { ...dependency, id: created.data.id, expectedVersion: created.data.version });
        assert.ok(edited.ok && edited.data.id === created.data.id && edited.data.version === created.data.version + 1);
        const holidayConflict = await read();
        assert.ok(holidayConflict.ok && holidayConflict.data.conflicts.some((item) => item.kind === "DEPENDENCY" && item.taskId === successor.id));
        assert.ok(holidayConflict.data.conflicts.some((item) => item.kind === "DEADLINE" && item.taskId === source.id));

        const fixed = { projectId, title: "Fixed supplier handover", onDate: "2026-11-24", isFixed: true, isEventDay: false };
        const marker = await saveMilestoneStageA(db, admin, fixed);
        assert.ok(marker.ok);
        const moved = await saveMilestoneStageA(db, admin, { ...fixed, id: marker.data.id, expectedVersion: marker.data.version, onDate: "2026-11-25" });
        assert.ok(!moved.ok && moved.code === "INVALID");
        const event = await saveMilestoneStageA(db, admin, { ...fixed, title: "Event without fixed date", isFixed: false, isEventDay: true });
        assert.ok(event.ok && event.data.isEventDay && !event.data.isFixed);

        const newPlan = await previewOrSaveTaskPlan(db, admin, {
          ...patch, expectedPlanningVersion: saved.data.plan.planningVersion,
          expectedTaskUpdatedAt: saved.data.plan.taskUpdatedAt, plannedEndOn: "2026-11-24",
        }, true);
        assert.ok(newPlan.ok);
        assert.equal(workloadFixtureFingerprint([await db.task.findUniqueOrThrow({ where: { id: successor.id } })]), workloadFixtureFingerprint([successor]));
        assert.equal((await deleteDependencyStageA(db, admin, created.data.id, created.data.version)).ok, false);
        assert.ok((await deleteDependencyStageA(db, admin, edited.data.id, edited.data.version)).ok);
        const reload = await read();
        assert.ok(reload.ok);
        assert.equal(reload.data.dependencies.length, 0);
        assert.equal(reload.data.milestones.find((item) => item.id === marker.data.id)?.onDate, fixed.onDate);
        assert.equal(reload.data.plans.find((plan) => plan.taskId === source.id)?.dueDate, source.dueDate?.toISOString());
        assert.equal(await db.task.count({ where: { projectId } }), 2);
        const current = await db.task.findUniqueOrThrow({ where: { id: source.id } });
        assert.equal(current.status, "IN_PROGRESS");
        assert.deepEqual(current.startDate, source.startDate);
      } finally {
        await db.$transaction(async (tx) => {
          await assertWorkloadDatabaseIdentity(tx);
          await tx.timelineAudit.deleteMany({ where: { projectId } });
          await tx.project.delete({ where: { id: projectId } });
        });
      }
    });
  } finally {
    await db.$disconnect();
  }
});
