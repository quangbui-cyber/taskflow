import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { type Prisma } from "@prisma/client";
import {
  bootstrapTaskPlanRevisionsTx, recordNewTaskRevisionsTx, requireWorkloadPlanningReady,
} from "../lib/workload/revisionBootstrap";
import { saveTaskPlanCoreTx, toTaskPlanDTO } from "../lib/workload/taskPlan";
import { timelineAudit } from "../lib/workload/timelineService";
import { addDays, todayVN } from "../lib/workload/timelineDates";
import { assertWorkloadDatabaseIdentity, createWorkloadTestDb, workloadFixtureFingerprint } from "./helpers/workloadTestDb";

const date = (day: string) => new Date(day + "T00:00:00Z");

test("Stage A bootstrap uses contiguous audit evidence, keeps unknown history and a first forecast separate", async () => {
  const db = await createWorkloadTestDb();
  const [userId, approverId, projectId, taskId, unplannedId, unknownPlanId] = Array.from({ length: 6 }, () => randomUUID());
  const cutoverAt = new Date("2026-12-01T00:00:00.000Z");
  const sourceCommit = randomUUID();
  const rollback = new Error("Roll back wl-17 fixtures");
  const fingerprint = async () => workloadFixtureFingerprint(await Promise.all([
    db.task.findMany({ select: { id: true, plannedStartOn: true, plannedEndOn: true, planningVersion: true }, orderBy: { id: "asc" } }),
    db.timelineAudit.count(), db.taskPlanRevision.count(), db.revisionBootstrapRun.count(),
  ]));
  try {
    const before = await fingerprint();
    await assert.rejects(db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      const noBootstrap = await requireWorkloadPlanningReady(tx);
      assert.equal(noBootstrap.ok, false);
      if (!noBootstrap.ok) assert.equal(noBootstrap.code, "BOOTSTRAP_REQUIRED");

      await tx.user.createMany({ data: [userId, approverId].map((id) => ({
        id, name: "wl-17 fixture", email: id + "@test.invalid", passwordHash: "unused",
      })) });
      await tx.project.create({ data: { id: projectId, ownerId: userId, name: "wl-17 project" } });
      const created = { projectId, creatorId: userId, title: "wl-17 task", createdAt: date("2026-10-01") };
      const initial = await tx.task.create({ data: { ...created, id: taskId } });
      await tx.task.create({ data: { ...created, id: unplannedId } });
      await tx.task.create({ data: {
        ...created, id: unknownPlanId, plannedStartOn: date("2026-11-20"), plannedEndOn: date("2026-11-23"), planningVersion: 2,
      } });
      const input = { cutoverAt, sourceCommit };
      await tx.revisionBootstrapRun.create({ data: input });
      assert.equal((await requireWorkloadPlanningReady(tx)).ok, false);

      const planViaStageA = async (tx: Prisma.TransactionClient, current: typeof initial, start: string, end: string, auditedAt: Date) => {
        const saved = await saveTaskPlanCoreTx(tx, {
          taskId, expectedTaskUpdatedAt: current.updatedAt.toISOString(), expectedPlanningVersion: current.planningVersion,
          plannedStartOn: start, plannedEndOn: end,
        });
        assert.ok(saved.ok);
        const audit = await timelineAudit(tx, { id: userId }, projectId, "PLAN_SAVED",
          toTaskPlanDTO(current, true), toTaskPlanDTO(saved.data, true), taskId);
        await tx.timelineAudit.update({ where: { id: audit.id }, data: { createdAt: auditedAt } });
        return { task: saved.data, auditId: audit.id };
      };
      const firstPlan = await planViaStageA(tx, initial, "2026-11-01", "2026-11-05", date("2026-10-15"));
      const secondPlan = await planViaStageA(tx, firstPlan.task, "2026-11-10", "2026-11-15", date("2026-11-01"));
      assert.equal(await tx.taskPlanRevision.count({ where: { taskId } }), 0);

      await tx.revisionBootstrapRun.updateMany({ where: input, data: { auditCursor: secondPlan.auditId } });
      const run = await bootstrapTaskPlanRevisionsTx(tx, { ...input, auditCursor: secondPlan.auditId });
      assert.equal(run.status, "COMPLETE");
      const ready = await requireWorkloadPlanningReady(tx);
      assert.ok(ready.ok);
      assert.equal(ready.runId, run.id);
      assert.match(ready.checksum, /^[0-9a-f]{64}$/);
      assert.ok(ready.counts.tasks >= 3);
      const [early, baseline] = await tx.taskPlanRevision.findMany({
        where: { taskId, status: "APPLIED" }, orderBy: { validFrom: "asc" },
      });
      assert.ok(early && baseline);
      assert.equal(early.validFrom?.toISOString(), date("2026-10-15").toISOString());
      assert.equal(early.validTo?.toISOString(), date("2026-10-31").toISOString());
      assert.equal(early.evidenceFrom?.toISOString(), date("2026-10-15").toISOString());
      assert.equal(early.participantsSnapshot, null);
      assert.deepEqual(early.baseRelevantSnapshot, { timelineAuditId: firstPlan.auditId });
      assert.equal(baseline.validFrom?.toISOString(), date("2026-11-01").toISOString());
      assert.equal(baseline.validTo, null);
      assert.equal(baseline.plannedStartOn?.toISOString(), secondPlan.task.plannedStartOn?.toISOString());
      assert.equal(baseline.plannedEndOn?.toISOString(), secondPlan.task.plannedEndOn?.toISOString());
      assert.equal(await tx.taskPlanRevision.count({ where: { taskId, validFrom: { lte: date("2026-10-14") } } }), 0);

      const unknown = await tx.taskPlanRevision.findFirstOrThrow({ where: { taskId: unknownPlanId, status: "APPLIED" } });
      assert.equal(unknown.validFrom?.toISOString(), cutoverAt.toISOString());
      assert.equal(unknown.evidenceFrom, null);
      assert.equal(unknown.plannedStartOn?.toISOString(), date("2026-11-20").toISOString());
      const unplanned = await tx.taskPlanRevision.findFirstOrThrow({ where: { taskId: unplannedId, status: "APPLIED" } });
      assert.equal(unplanned.plannedStartOn, null);
      assert.equal(unplanned.plannedEndOn, null);

      const retry = await bootstrapTaskPlanRevisionsTx(tx, { ...input, auditCursor: secondPlan.auditId });
      assert.equal(retry.id, run.id);
      assert.equal(retry.checksum, run.checksum);
      assert.equal(await tx.taskPlanRevision.count({ where: { taskId } }), 2);

      const futureOn = date("2099-01-01");
      const forecast = await tx.taskPlanRevision.create({ data: {
        taskId, proposedFrom: futureOn, plannedStartOn: futureOn, plannedEndOn: futureOn,
        participantsSnapshot: [], basePlanningVersion: secondPlan.task.planningVersion, baseRelevantSnapshot: {},
        status: "APPROVED_FUTURE", provenance: "PROPOSAL", originAuthorId: userId, approvedBy: approverId,
      } });
      assert.equal(forecast.validFrom, null);
      assert.equal((await tx.taskPlanRevision.findFirstOrThrow({
        where: { taskId, status: "APPLIED", validFrom: { lte: futureOn }, validTo: null },
      })).id, baseline.id);

      const newTask = await tx.task.create({ data: { projectId, creatorId: userId, title: "wl-17 new task" } });
      await recordNewTaskRevisionsTx(tx, [newTask]);
      const newBaseline = await tx.taskPlanRevision.findFirstOrThrow({ where: { taskId: newTask.id, status: "APPLIED" } });
      assert.equal(newBaseline.provenance, "NEW_TASK");
      assert.equal(newBaseline.plannedStartOn, null);
      const today = todayVN();
      const nextPlan = await planViaStageA(tx, secondPlan.task, today, today, new Date());
      assert.equal(nextPlan.task.planningVersion, secondPlan.task.planningVersion + 1);
      const official = await tx.taskPlanRevision.findFirstOrThrow({ where: { taskId, status: "APPLIED", validTo: null } });
      assert.equal(official.validFrom?.toISOString(), date(today).toISOString());
      assert.equal(official.plannedStartOn?.toISOString(), date(today).toISOString());
      assert.equal((await tx.taskPlanRevision.findUniqueOrThrow({ where: { id: baseline.id } })).validTo?.toISOString(),
        date(addDays(today, -1)).toISOString());
      assert.equal((await tx.taskPlanRevision.findUniqueOrThrow({ where: { id: forecast.id } })).status, "APPROVED_FUTURE");

      const stale = await saveTaskPlanCoreTx(tx, {
        taskId, expectedTaskUpdatedAt: secondPlan.task.updatedAt.toISOString(), expectedPlanningVersion: secondPlan.task.planningVersion,
        plannedStartOn: today, plannedEndOn: today,
      });
      assert.equal(stale.ok, false);
      if (!stale.ok) assert.equal(stale.code, "STALE");
      assert.equal(await tx.taskPlanRevision.count({ where: { taskId, status: "APPLIED" } }), 3);
      await tx.task.delete({ where: { id: taskId } });
      assert.equal(await tx.taskPlanRevision.count({ where: { taskId, liveTaskId: null } }), 4);
      throw rollback;
    }, { timeout: 40_000 }), (error) => error === rollback);
    assert.equal(await fingerprint(), before);
  } finally {
    await db.$disconnect();
  }
});
