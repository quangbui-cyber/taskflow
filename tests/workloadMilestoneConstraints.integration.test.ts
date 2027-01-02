import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { deleteMilestoneConstraintTx, evaluateMilestoneConstraints, readMilestoneConstraints, saveMilestoneConstraintTx } from "../lib/workload/milestoneConstraints";
import { assertWorkloadDatabaseIdentity, createWorkloadTestDb, workloadFixtureFingerprint } from "./helpers/workloadTestDb";

test("milestone constraints enforce project rights, trailing versions and fixed day boundaries", async (t) => {
  const previous = process.env.WORKLOAD_ENABLED;
  const previousPlanning = process.env.WORKLOAD_PLANNING_ENABLED;
  process.env.WORKLOAD_ENABLED = "true";
  process.env.WORKLOAD_PLANNING_ENABLED = "false";
  t.after(() => {
    if (previous === undefined) delete process.env.WORKLOAD_ENABLED;
    else process.env.WORKLOAD_ENABLED = previous;
    if (previousPlanning === undefined) delete process.env.WORKLOAD_PLANNING_ENABLED;
    else process.env.WORKLOAD_PLANNING_ENABLED = previousPlanning;
  });
  const db = await createWorkloadTestDb();
  const rollback = new Error("fixture rollback");
  try {
    const fingerprint = async () => workloadFixtureFingerprint(await db.timelineAudit.findMany({ orderBy: { id: "asc" } }));
    const before = await fingerprint();
    await assert.rejects(db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      const makeUser = (role: string) => {
        const id = randomUUID();
        return tx.user.create({ data: { id, name: "Fixture", email: id + "@test.invalid", role, passwordHash: "unused" } });
      };
      const admin = await makeUser("ADMIN");
      const outsider = await makeUser("USER");
      const project = await tx.project.create({ data: { ownerId: admin.id, name: "Fixture", category: "INTERNAL" } });
      const other = await tx.project.create({ data: { ownerId: admin.id, name: "Foreign", category: "INTERNAL" } });
      const a = await tx.task.create({ data: { projectId: project.id, creatorId: admin.id, title: "A" } });
      const b = await tx.task.create({ data: { projectId: project.id, creatorId: admin.id, title: "B" } });
      const fc = await tx.projectMilestone.create({ data: { projectId: other.id, title: "Foreign", onDate: new Date("2026-11-20") } });
      const milestone = await tx.projectMilestone.create({ data: { projectId: project.id, title: "Fixed", onDate: new Date("2026-11-20"), isFixed: true } });
      const calendar = await tx.workCalendarVersion.create({ data: {
        projectId: project.id, weekdays: [1, 2, 3, 4, 5], exceptions: [], effectiveFrom: new Date("2026-11-01"), version: 1,
      } });
      await tx.taskDependency.create({ data: { predecessorId: a.id, successorId: b.id, type: "FS", calendarVersionId: calendar.id } });
      const input = { taskId: b.id, milestoneId: milestone.id, boundary: "FINISH", relation: "ON_OR_BEFORE" } as const;
      assert.equal((await saveMilestoneConstraintTx(tx, outsider, input)).ok, false);
      assert.equal((await saveMilestoneConstraintTx(tx, admin, { ...input, milestoneId: fc.id })).ok, false);
      const created = await saveMilestoneConstraintTx(tx, admin, input);
      assert.ok(created.ok);
      const fixed = { ...milestone, onDate: "2026-11-20" };
      const plan = { taskId: b.id, plannedStartOn: "2026-11-18", plannedEndOn: "2026-11-21" };
      assert.equal(evaluateMilestoneConstraints(plan, fixed, [created.data])[0]?.kind, "FIXED_MILESTONE");
      assert.deepEqual(evaluateMilestoneConstraints({ ...plan, taskId: a.id }, fixed, [created.data]), []);
      assert.deepEqual(evaluateMilestoneConstraints(plan, { ...fixed, isFixed: false }, [created.data]), []);
      assert.equal(evaluateMilestoneConstraints({ ...plan, plannedEndOn: null }, fixed, [created.data])[0]?.kind, "MISSING_PLAN");
      assert.deepEqual(await readMilestoneConstraints(tx, outsider, project.id), []);
      assert.deepEqual(await readMilestoneConstraints(tx, admin, project.id), [created.data]);

      assert.equal((await saveMilestoneConstraintTx(tx, admin, { ...input, id: created.data.id, expectedVersion: 42 })).ok, false);
      const updated = await saveMilestoneConstraintTx(tx, admin, { ...input, id: created.data.id, expectedVersion: 1, calendarVersionId: calendar.id });
      assert.ok(updated.ok && updated.data.version === 2);
      const stale = await deleteMilestoneConstraintTx(tx, admin, { id: created.data.id, expectedVersion: 1 });
      assert.ok(!stale.ok && stale.code === "STALE");
      assert.equal((await deleteMilestoneConstraintTx(tx, admin, { id: created.data.id, expectedVersion: 2 })).ok, true);
      assert.deepEqual(await tx.projectMilestone.findUnique({ where: { id: milestone.id } }), milestone);
      assert.equal(await tx.timelineAudit.count({ where: { projectId: project.id } }), 3);
      throw rollback;
    }), (error) => error === rollback);
    assert.equal(await fingerprint(), before);
  } finally {
    await db.$disconnect();
  }
});


test("the isolated database has the constraint table, all three references, and the unique target key", async () => {
  const db = await createWorkloadTestDb();
  try {
    const catalog = await db.$queryRaw<{ keys: bigint; references: bigint }[]>`
      SELECT COUNT(*) FILTER (WHERE contype = 'p') AS keys,
             COUNT(*) FILTER (WHERE contype = 'f' AND convalidated) AS references
      FROM pg_constraint WHERE conrelid = 'public."MilestoneTaskConstraint"'::regclass
    `;
    assert.deepEqual(catalog, [{ keys: BigInt(1), references: BigInt(3) }]);
    const indexes = await db.$queryRaw<{ indexdef: string }[]>`
      SELECT indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND indexname = 'MilestoneTaskConstraint_target_key'
    `;
    assert.match(indexes[0]?.indexdef ?? "", /CREATE UNIQUE INDEX/);
  } finally {
    await db.$disconnect();
  }
});
