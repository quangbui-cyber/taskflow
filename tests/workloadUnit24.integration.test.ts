import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ensureOfficialPlanningSnapshot } from "../lib/workload/officialReadBoundary";
import { activateDueRevisionTx } from "../lib/workload/revisionActivation";
import { resolveAppliedPlanAt, resolveApprovedForecastPlanAt } from "../lib/workload/revisionResolver";
import { addDays } from "../lib/workload/timelineDates";
import { approveActivationFixture } from "./helpers/workloadActivationFixture";
import { withWorkloadSupportFixture } from "./helpers/workloadSupportFixture";
import { assertWorkloadDatabaseIdentity } from "./helpers/workloadTestDb";

test("late official read and a concurrent worker activate exactly once with uninterrupted D-1/D history", async () => {
  await withWorkloadSupportFixture(async (f) => {
    const [task] = f.tasks;
    const on = f.effectiveOn;
    const end = addDays(on, 4);
    const previousDay = addDays(on, -1);
    const previous = await resolveAppliedPlanAt(f.db, task.id, previousDay);
    assert.ok(previous);
    const future = await f.db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      await tx.taskParticipation.create({ data: { taskId: task.id, liveTaskId: task.id, userId: f.lead, role: "LEAD", intensity: "MEDIUM" } });
      return approveActivationFixture(tx, { taskId: task.id, authorId: f.lead, approverId: f.admin, participantId: f.helper, on, end });
    }, { timeout: 25_000 });
    const asOf = new Date(addDays(on, 3) + "T08:00:00+07:00");
    assert.equal((await resolveAppliedPlanAt(f.db, task.id, on))?.id, previous.id);
    assert.equal((await resolveApprovedForecastPlanAt(f.db, task.id, on))?.revision.id, future);
    const [read, worker] = await Promise.all([
      ensureOfficialPlanningSnapshot(f.db, { taskIds: [task.id], asOf }),
      f.db.$transaction(async (tx) => {
        await assertWorkloadDatabaseIdentity(tx);
        return activateDueRevisionTx(tx, { taskId: task.id, asOf, activationKey: "worker:" + randomUUID() });
      }, { timeout: 25_000 }),
    ]);
    assert.equal([...read, worker].filter((result) => result.status === "APPLIED").length, 1);
    assert.equal(await f.db.workloadAudit.count({ where: { kind: "REVISION_ACTIVATED", entityId: future } }), 1);
    const historical = await resolveAppliedPlanAt(f.db, task.id, previousDay);
    assert.equal(historical?.id, previous.id);
    assert.equal(historical.validTo?.toISOString().slice(0, 10), previousDay);
    const official = await resolveAppliedPlanAt(f.db, task.id, on);
    assert.equal(official?.id, future);
    assert.equal(official.activatedOn?.toISOString().slice(0, 10), on);
    assert.equal(await resolveApprovedForecastPlanAt(f.db, task.id, on), null);
    const current = await f.db.task.findUniqueOrThrow({ where: { id: task.id } });
    assert.equal(current.plannedStartOn?.toISOString().slice(0, 10), on);
    assert.equal(current.planningVersion, task.planningVersion + 1);
    assert.equal(current.assigneeId, task.assigneeId);
    const participants = await f.db.taskParticipation.findMany({ where: { taskId: task.id }, include: { intensityIntervals: true } });
    assert.deepEqual(participants.map((row) => row.userId), [f.helper]);
    assert.equal(participants[0].intensityIntervals[0].overrideRate?.toNumber(), 0);
  });
});
