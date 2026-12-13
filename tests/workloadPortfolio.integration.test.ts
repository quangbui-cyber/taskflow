import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { queryPortfolio, querySchedule } from "../lib/workload/queries";
import { assertWorkloadDatabaseIdentity, createWorkloadTestDb, withWorkloadUserFixture } from "./helpers/workloadTestDb";

test("company schedule counts open work across projects, and overview filters use the supplied as-of date", async (t) => {
  const original = process.env.WORKLOAD_ENABLED;
  process.env.WORKLOAD_ENABLED = "true";
  t.after(() => { if (original === undefined) delete process.env.WORKLOAD_ENABLED; else process.env.WORKLOAD_ENABLED = original; });
  const db = await createWorkloadTestDb();
  const a = randomUUID(), b = randomUUID(), c = randomUUID();
  const ids = [a, b, c];
  const search = `WL09 ${a.slice(0, 8)}`;
  const asOf = "2026-11-19";
  const from = "2026-11-18";
  const to = "2026-11-20";
  try {
    await withWorkloadUserFixture(db, async (actor) => {
      await db.$transaction(async (tx) => {
        await assertWorkloadDatabaseIdentity(tx);
        await tx.project.createMany({ data: [
          { id: a, name: search + " Confirmed", status: "ON_PROCESS", executionStartAt: new Date("2026-11-24") },
          { id: b, name: search + " Waiting", status: "PENDING" },
          { id: c, name: search + " Completed", status: "DONE" },
        ].map((project) => ({ ...project, ownerId: actor.id, category: "INTERNAL" as const })) });
        await tx.projectMember.create({ data: { projectId: a, userId: actor.id } });
        const planned = { plannedStartOn: new Date(from), plannedEndOn: new Date(to), assigneeId: actor.id };
        await tx.task.createMany({ data: [
          { ...planned, title: "Three date task", projectId: a, dueDate: new Date("2026-11-18T09:00:00Z") },
          { ...planned, title: "Another project", projectId: b, plannedStartOn: new Date(to) },
          { title: "Unknown dates", projectId: b, assigneeId: actor.id },
          { title: "Unknown assignment", projectId: a },
          { ...planned, title: "No remaining work", status: "DONE", projectId: a },
          { ...planned, title: "Cancelled", status: "CANCELLED", projectId: a },
        ].map((task) => ({ ...task, creatorId: actor.id })) });
      });
      try {
        const overview = await queryPortfolio(db, actor, { asOf, from, to, search });
        assert.ok(overview.ok);
        assert.deepEqual(overview.data.kpis, { running: 1, overdueTasks: 1, launchingIn7Days: 1, missingAssignment: 1 });
        const active = overview.data.focusList[0];
        assert.equal(active.openTasks, 2);
        assert.equal(active.unplannedTasks, 1);
        assert.equal(active.people[0].roleLabel, null);
        assert.equal(active.sourceHref, "/projects/" + a + "?view=gantt");
        const waiting = await queryPortfolio(db, actor, { asOf, from, to, search, status: "PENDING" });
        assert.ok(waiting.ok && waiting.data.focusList.every((project) => project.status === "PENDING"));
        const calendar = await querySchedule(db, actor, { asOf, from, to, search });
        assert.ok(calendar.ok);
        assert.equal(calendar.data.rows.length, 1);
        assert.equal(calendar.data.noDate.length, 0);
        const counts = calendar.data.people.find(({ userId }) => userId === actor.id);
        assert.deepEqual(counts?.counts, [
          { date: from, count: 1 }, { date: asOf, count: 1 }, { date: to, count: 2 },
        ]);
        assert.equal(counts?.unplanned, 1);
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
