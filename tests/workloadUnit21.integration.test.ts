import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { cancelHandover, planHandovers } from "../lib/workload/handovers";
import { setGrant } from "../lib/workload/settings";
import { addDays } from "../lib/workload/timelineDates";
import { withWorkloadSupportFixture } from "./helpers/workloadSupportFixture";

test("a Workload grant alone cannot schedule a native handover, and cancellation stands down queued successors", async () => {
  await withWorkloadSupportFixture(async ({ db, tasks, ids, lead, helper, admin, reviewer, programId, scope, effectiveOn }) => {
    const [task] = tasks;
    const selected = [{ id: task.id, planningVersion: task.planningVersion, updatedAt: task.updatedAt.toISOString() }];
    const grant = { requestKey: randomUUID(), kind: "PROGRAM_COORDINATOR" as const, scopeId: programId, userId: reviewer,
      granted: true, expectedGranted: false };
    assert.ok((await setGrant(db, { id: admin }, grant)).ok);
    const denied = await planHandovers(db, { id: reviewer }, { programId, expectedProgramVersion: scope.programVersion,
      effectiveOn, toUserId: helper, requestKey: randomUUID(), tasks: selected });
    assert.ok(denied.ok);
    assert.deepEqual(denied.value.outcomes, [{ taskId: task.id, status: "NOT_SCHEDULABLE", reason: "SOURCE" }]);
    assert.equal(await db.handoverIntent.count({ where: { taskId: { in: ids } } }), 0);

    const one = await planHandovers(db, { id: admin }, { programId, expectedProgramVersion: denied.value.programVersion,
      effectiveOn, toUserId: helper, requestKey: randomUUID(), tasks: selected });
    assert.ok(one.ok && one.value.outcomes[0].status === "PLANNED");
    const two = await planHandovers(db, { id: admin }, { programId, expectedProgramVersion: one.value.programVersion,
      effectiveOn: addDays(effectiveOn, 2), toUserId: lead, requestKey: randomUUID(), tasks: selected });
    assert.ok(two.ok && two.value.outcomes[0].status === "PLANNED");
    const first = await db.handoverIntent.findUniqueOrThrow({ where: { id: one.value.outcomes[0].intentId } });
    const second = await db.handoverIntent.findUniqueOrThrow({ where: { id: two.value.outcomes[0].intentId } });
    assert.equal(second.predecessorId, first.id);
    assert.equal(second.fromUserId, helper);
    assert.equal(await db.task.count({ where: { id: { in: ids }, assigneeId: lead } }), 2);
    assert.ok((await setGrant(db, { id: admin }, { ...grant, requestKey: randomUUID(), granted: false, expectedGranted: true })).ok);
    const cancel = { programId, expectedProgramVersion: two.value.programVersion, requestKey: randomUUID(),
      intentId: first.id, expectedVersion: first.version, reason: "Timeline changed" };
    assert.equal((await cancelHandover(db, { id: reviewer }, cancel)).ok, false);
    const done = await cancelHandover(db, { id: admin }, cancel);
    assert.ok(done.ok && done.value.needsReview === 1);
    assert.equal((await db.handoverIntent.findUniqueOrThrow({ where: { id: first.id } })).status, "CANCELLED");
    assert.equal((await db.handoverIntent.findUniqueOrThrow({ where: { id: second.id } })).status, "NEEDS_REVIEW");
    assert.equal(await db.task.count({ where: { id: { in: ids }, assigneeId: lead } }), 2);
  });
});
