import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { applyDueHandovers } from "../lib/workload/handoverWorker";
import { cancelHandover, planHandovers } from "../lib/workload/handovers";
import type { WorkloadWriteDb } from "../lib/workload/programMutation";
import { resolveAppliedPlanAt } from "../lib/workload/revisionResolver";
import { setGrant, setPeriodLock } from "../lib/workload/settings";
import { addDays, todayVN } from "../lib/workload/timelineDates";
import { withReviewTransaction } from "./helpers/workloadReviewFixture";
import { withWorkloadSupportFixture } from "./helpers/workloadSupportFixture";

async function schedule(db: WorkloadWriteDb, input: {
  programId: string; actor: string; taskId: string; recipient: string; on: string;
}) {
  const program = await db.workloadProgram.findUniqueOrThrow({ where: { id: input.programId } });
  const task = await db.task.findUniqueOrThrow({ where: { id: input.taskId } });
  const receipt = await planHandovers(db, { id: input.actor }, {
    programId: program.id, expectedProgramVersion: program.version, requestKey: randomUUID(), effectiveOn: input.on,
    toUserId: input.recipient, tasks: [{ id: task.id, planningVersion: task.planningVersion, updatedAt: task.updatedAt.toISOString() }],
  });
  assert.ok(receipt.ok);
  const [outcome] = receipt.value.outcomes;
  assert.equal(outcome.status, "PLANNED");
  return { id: outcome.intentId, programVersion: receipt.value.programVersion };
}

const clock = (on: string) => new Date(on + "T00:00:00+07:00");

test("VN midnight, concurrent workers, retry and selected-only native and historical assignee", () =>
  withWorkloadSupportFixture(async (f) => {
    const [task, unselected] = f.tasks;
    const { id } = await schedule(f.db, { programId: f.programId, actor: f.admin, taskId: task.id,
      recipient: f.helper, on: f.effectiveOn });
    const effective = clock(f.effectiveOn);
    for (const now of [clock(addDays(f.effectiveOn, -3)), new Date(effective.getTime() - 1)]) {
      assert.equal((await applyDueHandovers(f.db, { now })).applied, 0);
      assert.equal((await f.db.task.findUniqueOrThrow({ where: { id: task.id } })).assigneeId, f.lead);
    }
    const results = await Promise.all(Array.from({ length: 2 }, () => applyDueHandovers(f.db, { now: effective })));
    assert.equal(results.reduce((sum, result) => sum + result.applied, 0), 1);
    const saved = await f.db.task.findUniqueOrThrow({ where: { id: task.id } });
    assert.equal(saved.assigneeId, f.helper);
    assert.equal(saved.planningVersion, task.planningVersion + 1);
    assert.equal(saved.dueDate, task.dueDate);
    assert.deepEqual(await f.db.task.findUniqueOrThrow({ where: { id: unselected.id } }), unselected);
    const old = await resolveAppliedPlanAt(f.db, task.id, addDays(f.effectiveOn, -1));
    const current = await resolveAppliedPlanAt(f.db, task.id, f.effectiveOn);
    assert.equal((old?.baseRelevantSnapshot as { assigneeId: string }).assigneeId, f.lead);
    assert.equal((current?.baseRelevantSnapshot as { assigneeId: string }).assigneeId, f.helper);
    assert.equal((await f.db.handoverIntent.findUniqueOrThrow({ where: { id } })).status, "APPLIED");
    assert.equal((await applyDueHandovers(f.db, { now: effective })).applied, 0);
    assert.deepEqual(await f.db.task.findUniqueOrThrow({ where: { id: task.id } }), saved);
    assert.equal(await f.db.workloadAudit.count({ where: { entityId: id, kind: "HANDOVER_APPLIED" } }), 1);
    assert.equal(await f.db.notification.count({ where: { taskId: task.id } }), 0);
  }));

for (const cause of ["APPROVER_REVOKED", "RECIPIENT_CHANGED", "SOURCE_CHANGED", "PERIOD_LOCKED"] as const) {
  test("handover needs review for " + cause + " and keeps every Task field", () =>
    withReviewTransaction(async (tx, ids) => {
      const on = addDays(todayVN(), 7);
      const grant = { kind: "PROGRAM_COORDINATOR" as const, scopeId: ids.program, userId: ids.lead,
        granted: true, expectedGranted: false, requestKey: randomUUID() };
      assert.ok((await setGrant(tx, { id: ids.admin }, grant)).ok);
      await tx.projectMember.create({ data: { projectId: ids.project, userId: ids.outsider } });
      await tx.task.update({ where: { id: ids.task }, data: {
        executionParty: "SUPPLIER", externalPartyName: "Fixture vendor", dueDate: clock(addDays(on, 2)),
      } });
      const { id } = await schedule(tx, { programId: ids.program, actor: ids.lead, taskId: ids.task,
        recipient: ids.outsider, on });
      if (cause === "APPROVER_REVOKED") {
        assert.ok((await setGrant(tx, { id: ids.admin }, { ...grant,
          granted: false, expectedGranted: true, requestKey: randomUUID() })).ok);
      } else if (cause === "RECIPIENT_CHANGED") {
        await tx.projectMember.delete({ where: { projectId_userId: { projectId: ids.project, userId: ids.outsider } } });
      } else if (cause === "SOURCE_CHANGED") {
        await tx.task.update({ where: { id: ids.task }, data: { planningVersion: { increment: 1 } } });
      } else {
        assert.ok((await setPeriodLock(tx, { id: ids.admin }, { month: on.slice(0, 7), reason: cause, requestKey: randomUUID() })).ok);
      }
      const native = await tx.task.findUniqueOrThrow({ where: { id: ids.task } });
      assert.equal((await applyDueHandovers(tx, { now: clock(on) })).needsReview, 1);
      assert.deepEqual(await tx.task.findUniqueOrThrow({ where: { id: ids.task } }), native);
      assert.equal((await tx.handoverIntent.findUniqueOrThrow({ where: { id } })).status, "NEEDS_REVIEW");
      const audit = await tx.workloadAudit.findFirstOrThrow({ where: { entityId: id, kind: "HANDOVER_NEEDS_REVIEW" } });
      assert.deepEqual(audit.after, { status: "NEEDS_REVIEW", reason: cause });
    }));
}

for (const cancel of [false, true]) {
  test(cancel ? "cancelling predecessor marks successor for review" : "successor CAS uses the predecessor Task receipt", () =>
    withWorkloadSupportFixture(async (f) => {
      const [task] = f.tasks;
      const first = await schedule(f.db, { programId: f.programId, actor: f.admin, taskId: task.id, recipient: f.helper, on: f.effectiveOn });
      const nextOn = addDays(f.effectiveOn, 2);
      const second = await schedule(f.db, { programId: f.programId, actor: f.admin, taskId: task.id, recipient: f.lead, on: nextOn });
      if (cancel) {
        const cancelled = await cancelHandover(f.db, { id: f.admin }, { programId: f.programId,
          expectedProgramVersion: second.programVersion, requestKey: randomUUID(), intentId: first.id, expectedVersion: 1, reason: "Fixture" });
        assert.ok(cancelled.ok);
        assert.equal((await applyDueHandovers(f.db, { now: clock(nextOn) })).applied, 0);
        assert.equal((await f.db.handoverIntent.findUniqueOrThrow({ where: { id: second.id } })).status, "NEEDS_REVIEW");
        assert.deepEqual(await f.db.task.findUniqueOrThrow({ where: { id: task.id } }), task);
      } else {
        assert.equal((await applyDueHandovers(f.db, { now: clock(f.effectiveOn) })).applied, 1);
        assert.equal((await applyDueHandovers(f.db, { now: clock(nextOn) })).applied, 1);
        const saved = await f.db.task.findUniqueOrThrow({ where: { id: task.id } });
        assert.equal(saved.assigneeId, f.lead);
        assert.equal(saved.planningVersion, task.planningVersion + 2);
      }
    }));
}

test("ordinary Task edits before the effective day keep the handover applicable", () =>
  withWorkloadSupportFixture(async (f) => {
    const [task] = f.tasks;
    const { id } = await schedule(f.db, { programId: f.programId, actor: f.admin, taskId: task.id,
      recipient: f.helper, on: f.effectiveOn });
    const edited = await f.db.task.update({ where: { id: task.id }, data: { title: "Đổi tiêu đề", status: "IN_PROGRESS",
      order: task.order + 1, updatedAt: new Date(task.updatedAt.getTime() + 1_000) } });
    assert.notEqual(edited.updatedAt.getTime(), task.updatedAt.getTime());
    assert.equal((await applyDueHandovers(f.db, { now: clock(f.effectiveOn) })).applied, 1);
    const saved = await f.db.task.findUniqueOrThrow({ where: { id: task.id } });
    assert.equal(saved.assigneeId, f.helper);
    assert.equal(saved.title, "Đổi tiêu đề");
    assert.equal(saved.status, "IN_PROGRESS");
    assert.equal((await f.db.handoverIntent.findUniqueOrThrow({ where: { id } })).status, "APPLIED");
  }));

test("handover is refused before the planning bootstrap and the worker leaves due intents planned", () =>
  withReviewTransaction(async (tx, ids) => {
    const on = addDays(todayVN(), 7);
    assert.ok((await setGrant(tx, { id: ids.admin }, { kind: "PROGRAM_COORDINATOR", scopeId: ids.program, userId: ids.lead,
      granted: true, expectedGranted: false, requestKey: randomUUID() })).ok);
    await tx.projectMember.create({ data: { projectId: ids.project, userId: ids.outsider } });
    const { id } = await schedule(tx, { programId: ids.program, actor: ids.lead, taskId: ids.task, recipient: ids.outsider, on });
    // Một lượt bootstrap mới hơn chưa hoàn tất làm hệ thống lập kế hoạch chưa sẵn sàng (chỉ trong transaction này).
    await tx.revisionBootstrapRun.create({ data: { cutoverAt: new Date("2999-01-01T00:00:00Z"), sourceCommit: randomUUID() } });
    const program = await tx.workloadProgram.findUniqueOrThrow({ where: { id: ids.program } });
    const task = await tx.task.findUniqueOrThrow({ where: { id: ids.task } });
    const refused = await planHandovers(tx, { id: ids.lead }, {
      programId: program.id, expectedProgramVersion: program.version, requestKey: randomUUID(), effectiveOn: addDays(on, 1),
      toUserId: ids.admin, tasks: [{ id: task.id, planningVersion: task.planningVersion, updatedAt: task.updatedAt.toISOString() }],
    });
    assert.equal(refused.ok, false);
    assert.equal(!refused.ok && refused.code, "BOOTSTRAP_REQUIRED");
    assert.deepEqual(await applyDueHandovers(tx, { now: clock(on) }), { applied: 0, needsReview: 0, deferred: 0 });
    assert.equal((await tx.handoverIntent.findUniqueOrThrow({ where: { id } })).status, "PLANNED");
    assert.equal((await tx.task.findUniqueOrThrow({ where: { id: ids.task } })).assigneeId, task.assigneeId);
  }));
