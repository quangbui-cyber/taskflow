import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { querySchedule } from "../lib/workload/queries";
import { previewOrSaveTaskPlan } from "../lib/workload/timelineService";
import { assertWorkloadDatabaseIdentity, createWorkloadTestDb, withWorkloadUserFixture } from "./helpers/workloadTestDb";

test("Stage A full adds only Unit11 to the preflight manifest", async () => {
  const { stageATests } = await import("../scripts/workload/verify-stage-a.mjs");
  const preflight = stageATests("preflight");
  const full = stageATests("full");
  assert.ok(preflight.some(({ file }) => file === "tests/workloadStageA.integration.test.ts"));
  assert.deepEqual(full.slice(0, -1), preflight);
  assert.deepEqual(full.at(-1), { mode: "integration", suite: "flow", file: "tests/workloadUnit11.integration.test.ts" });
  assert.equal(new Set(full.map(({ file }) => file)).size, full.length);
  assert.ok(full.every(({ suite }) => ["foundation", "timeline", "portfolio", "planning", "flow"].includes(suite)));
});

test("Stage A shows task counts to an Account title without granting native project edits", async (t) => {
  for (const [key, value] of Object.entries({ WORKLOAD_ENABLED: "true", WORKLOAD_PLANNING_ENABLED: "false" })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const db = await createWorkloadTestDb();
  const projectId = randomUUID();
  const name = "WL11 Viewer " + projectId;
  try {
    await withWorkloadUserFixture(db, async (owner) => {
      await withWorkloadUserFixture(db, async (viewer) => {
        const seeded = await db.$transaction(async (tx) => {
          await assertWorkloadDatabaseIdentity(tx);
          await tx.user.update({ where: { id: viewer.id }, data: { role: "ACCOUNT" } });
          await tx.project.create({ data: { id: projectId, name, ownerId: owner.id, status: "ON_PROCESS" } });
          return tx.task.create({
            data: { projectId, creatorId: owner.id, assigneeId: owner.id, title: "Stage A count only",
              plannedStartOn: new Date("2026-11-18"), plannedEndOn: new Date("2026-11-20"),
            },
          });
        });
        try {
          const result = await querySchedule(db, viewer, {
            from: "2026-11-18", to: "2026-11-20", asOf: "2026-11-19", search: name,
          });
          assert.ok(result.ok);
          assert.equal(result.data.rows[0].sourceHref, null);
          const person = result.data.people.find(({ userId }) => userId === owner.id);
          assert.ok(person);
          assert.deepEqual(Object.keys(person).sort(), ["avatarUrl", "counts", "name", "unplanned", "userId"]);
          assert.deepEqual(person.counts, [
            { date: "2026-11-18", count: 1 }, { date: "2026-11-19", count: 1 }, { date: "2026-11-20", count: 1 },
          ]);
          const direct = await previewOrSaveTaskPlan(db, viewer, {
            taskId: seeded.id, expectedPlanningVersion: seeded.planningVersion, expectedTaskUpdatedAt: seeded.updatedAt.toISOString(),
            plannedStartOn: "2026-11-18", plannedEndOn: "2026-11-21", groupId: null,
          }, true);
          assert.ok(!direct.ok && direct.code === "FORBIDDEN");
          assert.deepEqual(await db.task.findUniqueOrThrow({ where: { id: seeded.id } }), seeded);
        } finally {
          await db.$transaction(async (tx) => {
            await assertWorkloadDatabaseIdentity(tx);
            await tx.timelineAudit.deleteMany({ where: { projectId } });
            await tx.project.delete({ where: { id: projectId } });
          });
        }
      });
    });
  } finally {
    await db.$disconnect();
  }
});
