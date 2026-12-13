import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { parseWorkloadParams } from "../lib/workload/portfolioParams";
import { queryPortfolio, querySchedule } from "../lib/workload/queries";
import { addDays, countdownLabel } from "../lib/workload/timelineDates";
import { assertWorkloadDatabaseIdentity, createWorkloadTestDb, withWorkloadUserFixture } from "./helpers/workloadTestDb";

test("Stage A overview and schedule use URL filters, the Vietnam as-of day and the same safe rows", async (t) => {
  for (const [key, value] of Object.entries({ WORKLOAD_ENABLED: "true", WORKLOAD_PLANNING_ENABLED: "false", CRM_ENABLED: "false" })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const db = await createWorkloadTestDb();
  const runId = randomUUID();
  const pendingId = randomUUID();
  const pastId = randomUUID();
  const backlogId = randomUUID();
  const ids = [runId, pendingId, pastId, backlogId];
  const search = `WL10 ${runId.slice(0, 8)}`;
  const parsed = parseWorkloadParams({ q: [search, "other"], status: "ALL" }, { from: -7, to: 55 });
  assert.ok(parsed.asOf);
  assert.equal(parsed.q, search);
  assert.equal(parsed.from, addDays(parsed.asOf, -7));
  const today = parsed.asOf;
  const date = (offset: number) => new Date(addDays(today, offset));
  const filters = { ...parsed, asOf: today };
  try {
    await withWorkloadUserFixture(db, async (actor) => {
      await db.$transaction(async (tx) => {
        await assertWorkloadDatabaseIdentity(tx);
        await tx.project.createMany({ data: [
          { id: runId, name: search + " Running", status: "ON_PROCESS" },
          { id: pendingId, name: search + " Pending", status: "PENDING", executionStartAt: date(2) },
          { id: pastId, name: search + " Past", status: "ON_PROCESS", executionStartAt: date(-2) },
          { id: backlogId, name: search + " Backlog", status: "ON_PROCESS" },
        ].map((project) => ({ ...project, ownerId: actor.id, category: "INTERNAL" as const })) });
        await tx.projectMember.create({ data: { projectId: runId, userId: actor.id } });
        await tx.projectMilestone.create({ data: { projectId: runId, title: "Permitted event", onDate: date(0), isEventDay: true } });
        await tx.task.createMany({ data: [
          { title: "Setup with plan", projectId: runId, assigneeId: actor.id, plannedStartOn: date(-1), plannedEndOn: date(1), dueDate: date(-1) },
          { title: "Task in second project", projectId: pendingId, assigneeId: actor.id, plannedStartOn: date(0), plannedEndOn: date(0) },
          { title: "Unknown owner and date", projectId: backlogId },
        ].map((task) => ({ ...task, creatorId: actor.id })) });
      });
      try {
        const overview = await queryPortfolio(db, actor, filters);
        assert.ok(overview.ok);
        assert.deepEqual(overview.data.kpis, { running: 3, overdueTasks: 1, launchingIn7Days: 2, missingAssignment: 3 });
        const expectedByFocus = { running: 3, overdue: 1, launch7: 2, unassigned: 3 } as const;
        for (const focus of Object.keys(expectedByFocus) as (keyof typeof expectedByFocus)[]) {
          const filtered = await queryPortfolio(db, actor, { ...filters, focus });
          assert.ok(filtered.ok);
          assert.equal(filtered.data.focusList.length, expectedByFocus[focus]);
        }
        const schedule = await querySchedule(db, actor, filters);
        assert.ok(schedule.ok);
        const days = schedule.data.rows.map(({ eventDate }) => eventDate && countdownLabel(today, eventDate)).sort();
        assert.deepEqual(days, ["D+2", "D-2", "D-day"]);
        assert.equal(schedule.data.noDate[0].name, search + " Backlog");
        const link = schedule.data.rows.find(({ name }) => name.endsWith(" Running"))?.sourceHref;
        assert.equal(link, "/projects/" + runId + "?view=gantt");
        assert.ok(schedule.data.rows.filter(({ sourceHref }) => sourceHref !== null).length === 1);
        const scoped = await querySchedule(db, actor, { ...filters, q: search + " Running" });
        assert.ok(scoped.ok && scoped.data.rows.length === 1);
        assert.equal(scoped.data.people.find(({ userId }) => userId === actor.id)?.counts.find(({ date }) => date === today)?.count, 2);
      } finally {
        await db.$transaction(async (tx) => {
          await assertWorkloadDatabaseIdentity(tx);
          await tx.project.deleteMany({ where: { id: { in: ids }, ownerId: actor.id } });
        });
      }
    });
  } finally {
    await db.$disconnect();
  }
});
