import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ensureOfficialPlanningSnapshot } from "../lib/workload/officialReadBoundary";
import { activateDueRevisionTx } from "../lib/workload/revisionActivation";
import { resolveAppliedPlanAt, resolveApprovedForecastPlanAt } from "../lib/workload/revisionResolver";
import { setGrant, setPeriodLock } from "../lib/workload/settings";
import { addDays, todayVN } from "../lib/workload/timelineDates";
import { approveActivationFixture } from "./helpers/workloadActivationFixture";
import { withReviewTransaction } from "./helpers/workloadReviewFixture";

for (const reason of ["APPROVER_REVOKED", "SOURCE_CHANGED", "PERIOD_LOCKED"] as const) {
  test(`due revision with ${reason} keeps the official baseline open`, () => withReviewTransaction(async (tx, ids) => {
    const grant = { kind: "PROGRAM_COORDINATOR" as const, scopeId: ids.program, userId: ids.lead,
      granted: true, expectedGranted: false, requestKey: randomUUID() };
    assert.ok((await setGrant(tx, { id: ids.admin }, grant)).ok);
    const on = addDays(todayVN(), 7);
    const end = addDays(on, 3);
    const previousDay = addDays(on, -1);
    const id = await approveActivationFixture(tx, { taskId: ids.task, authorId: ids.admin, approverId: ids.lead, on, end });
    const before = await resolveAppliedPlanAt(tx, ids.task, on);
    assert.ok(before);
    assert.equal(before.status, "APPLIED");
    assert.equal((await resolveApprovedForecastPlanAt(tx, ids.task, on))?.label, "PLANNED_NOT_APPLIED");
    const clock = (day: string) => new Date(day + "T08:00:00+07:00");
    const early = await ensureOfficialPlanningSnapshot(tx, { taskIds: [ids.task], asOf: clock(previousDay) });
    assert.deepEqual(early, []);

    if (reason === "APPROVER_REVOKED") {
      assert.ok((await setGrant(tx, { id: ids.admin }, { ...grant, granted: false, expectedGranted: true, requestKey: randomUUID() })).ok);
    } else if (reason === "SOURCE_CHANGED") {
      const project = await tx.project.create({ data: { ownerId: ids.admin, name: "Moved fixture" } });
      await tx.task.update({ where: { id: ids.task }, data: { projectId: project.id } });
    } else {
      assert.ok((await setPeriodLock(tx, { id: ids.admin }, { month: on.slice(0, 7), reason: "Fixture lock", requestKey: randomUUID() })).ok);
    }
    const originalTask = await tx.task.findUniqueOrThrow({ where: { id: ids.task } });
    const result = await activateDueRevisionTx(tx, { taskId: ids.task, asOf: clock(addDays(on, 2)), activationKey: randomUUID() });
    assert.deepEqual(result, { status: "NEEDS_REVIEW", revisionId: id, reason });
    assert.deepEqual(await tx.task.findUniqueOrThrow({ where: { id: ids.task } }), originalTask);
    assert.equal((await resolveAppliedPlanAt(tx, ids.task, previousDay))?.id, before.id);
    assert.equal((await resolveAppliedPlanAt(tx, ids.task, on))?.id, before.id);
    assert.equal((await resolveAppliedPlanAt(tx, ids.task, addDays(on, 3)))?.validTo, null);
    assert.equal(await resolveApprovedForecastPlanAt(tx, ids.task, on), null);
    assert.equal((await tx.taskPlanRevision.findUniqueOrThrow({ where: { id } })).validFrom, null);
    assert.deepEqual(await ensureOfficialPlanningSnapshot(tx, { taskIds: [ids.task], asOf: clock(addDays(on, 3)) }), []);
    assert.equal(await tx.workloadAudit.count({ where: { entityId: id, kind: "REVISION_NEEDS_REVIEW" } }), 1);
  }));
}
