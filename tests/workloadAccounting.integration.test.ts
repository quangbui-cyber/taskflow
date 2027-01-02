import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { applyAccountingSwitch, previewAccountingSwitch, type AccountingSwitchRequest } from "../lib/workload/accountingSwitch";
import { calculateWorkload } from "../lib/workload/engine";
import { loadCompanyWorkloadInputs } from "../lib/workload/loadData";
import { resolveAppliedPlanAt } from "../lib/workload/revisionResolver";
import { addDays, startOfMonth, todayVN } from "../lib/workload/timelineDates";
import { withWorkloadSupportFixture } from "./helpers/workloadSupportFixture";
import { assertWorkloadDatabaseIdentity } from "./helpers/workloadTestDb";

test("confirmed switch preserves D-1/D in both directions, with no fallback after coverage deteriorates", async () => {
  await withWorkloadSupportFixture(async (f) => {
    const effective = f.effectiveOn;
    const prior = addDays(effective, -1);
    const after = addDays(effective, 1);
    const through = addDays(effective, 3);
    const now = new Date();
    const actor = { id: f.admin };
    const rollback = new Error("Rollback switch fixture");
    await assert.rejects(f.db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      const [task, quick] = f.tasks;
      const policy = { monthlyPoints: [{ tier: "A", phase: "DELIVERY", sizingRole: "LEAD", intensity: "HEAVY", points: 31 }],
        actualCapacity: [], calendarVersionIds: [], hoursToPoints: 0.5, staffing: { allowedLevels: [] }, onboardingTemplates: [] };
      const policyVersion = (await tx.workloadPolicyVersion.aggregate({ _max: { version: true } }))._max.version ?? 0;
      await tx.workloadPolicyVersion.create({ data: { effectiveFrom: new Date(prior), version: policyVersion + 1, payload: policy } });
      await tx.workloadProgram.update({ where: { id: f.programId }, data: { tier: "A" } });
      await tx.participationSegment.updateMany({ where: { id: { in: f.primary.segmentIds }, participationId: f.primary.id },
        data: { startsOn: new Date(prior), endsOn: new Date(through) } });
      await tx.workloadStaffLevelHistory.create({ data: { userId: f.lead, startsOn: new Date(prior), level: "AM" } });
      await tx.workCalendarVersion.create({ data: { projectId: f.projectId, version: 1, effectiveFrom: new Date(prior),
        weekdays: [1, 2, 3, 4, 5, 6, 7], exceptions: [] } });
      await tx.effortTemplateVersion.create({ data: { startsOn: new Date(prior), role: "LEAD", intensity: "HEAVY",
        programTypeCode: "GLOBAL", tier: "ANY", workTypeCode: f.programId, hoursPerWorkingDay: 2 } });
      await tx.scopeResponsibility.create({ data: { scopeId: f.scope.id, participationId: f.primary.id,
        startsOn: new Date(prior), endsOn: new Date(through), kind: "EXECUTE" } });
      const old = await resolveAppliedPlanAt(tx, task.id, prior);
      const unplanned = await resolveAppliedPlanAt(tx, quick.id, prior);
      assert.ok(old && unplanned);
      await tx.taskPlanRevision.update({ where: { id: old.id }, data: {
        plannedStartOn: new Date(prior), plannedEndOn: new Date(through), workTypeCode: f.programId,
      } });
      await tx.taskPlanRevision.update({ where: { id: unplanned.id }, data: {
        plannedStartOn: new Date(addDays(through, 1)), plannedEndOn: new Date(addDays(through, 1)),
      } });
      const request: AccountingSwitchRequest = { programId: f.programId, participationId: f.primary.id,
        expectedProgramVersion: f.scope.programVersion, expectedParticipationVersion: f.primary.version,
        effectiveOn: effective, target: "TASK", requestKey: randomUUID() };
      const denied = await previewAccountingSwitch(tx, { id: f.lead }, request, now);
      assert.equal(denied.ok, false);
      const preview = await previewAccountingSwitch(tx, actor, request, now);
      assert.ok(preview.ok && preview.value.canApply);
      assert.equal(await tx.accountingSourceInterval.count({ where: { participationId: f.primary.id } }), 0);
      const applied = await applyAccountingSwitch(tx, actor, { ...request, previewToken: preview.value.hash }, now);
      assert.ok(applied.ok);
      const replay = await applyAccountingSwitch(tx, actor, { ...request, previewToken: preview.value.hash }, now);
      assert.deepEqual(replay, applied);
      const read = (start = prior) => loadCompanyWorkloadInputs(tx, actor, { from: start, to: through,
        asOf: now, programIds: [f.programId] });
      const switched = await read();
      assert.ok(switched.ok);
      assert.deepEqual(calculateWorkload(switched).daily.map(({ source }) => source), ["TOTAL", "TASK", "TASK", "TASK", "TASK"]);
      assert.equal(calculateWorkload(switched).daily[1].points, 1);
      await tx.taskPlanRevision.update({ where: { id: unplanned.id }, data: { plannedStartOn: null, plannedEndOn: null } });
      const degraded = await read(effective);
      assert.ok(degraded.ok);
      const damaged = calculateWorkload(degraded);
      assert.equal(damaged.daily[0].source, "TASK");
      assert.equal(damaged.daily[0].completePoints, null);
      assert.equal(damaged.daily[0].points, 1);
      assert.equal(damaged.coverage.missingCategories.MISSING_PLANNED_DATES, 1);
      const back: AccountingSwitchRequest = { ...request, target: "TOTAL", effectiveOn: after, requestKey: randomUUID(),
        expectedProgramVersion: applied.value.programVersion, expectedParticipationVersion: applied.value.participationVersion };
      const reverse = await previewAccountingSwitch(tx, actor, back, now);
      assert.ok(reverse.ok && reverse.value.canApply);
      await tx.workloadPolicyVersion.create({ data: { effectiveFrom: new Date(after), version: policyVersion + 2,
        payload: { ...policy, monthlyPoints: [] } } });
      const stale = await applyAccountingSwitch(tx, actor, { ...back, previewToken: reverse.value.hash }, now);
      assert.deepEqual(stale.ok ? null : stale.code, "STALE");
      const unavailable = await previewAccountingSwitch(tx, actor, back, now);
      assert.ok(unavailable.ok && !unavailable.value.canApply);
      const refusal = await applyAccountingSwitch(tx, actor, { ...back, previewToken: unavailable.value.hash }, now);
      assert.deepEqual(refusal.ok ? null : refusal.code, "TOTAL_NOT_CONFIGURED");
      await tx.workloadPolicyVersion.create({ data: { effectiveFrom: new Date(after), version: policyVersion + 3, payload: policy } });
      const restored = await previewAccountingSwitch(tx, actor, back, now);
      assert.ok(restored.ok && restored.value.canApply);
      const returned = await applyAccountingSwitch(tx, actor, { ...back, previewToken: restored.value.hash }, now);
      assert.ok(returned.ok);
      const intervals = await tx.accountingSourceInterval.findMany({ where: { participationId: f.primary.id }, orderBy: { startsOn: "asc" } });
      assert.deepEqual(intervals.map(({ source, startsOn, endsOn }) =>
        [source, startsOn.toISOString().slice(0, 10), endsOn.toISOString().slice(0, 10)]), [
        ["TOTAL", prior, prior], ["TASK", effective, effective], ["TOTAL", after, through],
      ]);
      const locked = startOfMonth(through);
      const audit = await tx.workloadAudit.create({ data: { actorId: f.admin, kind: "PERIOD_LOCKED", entityType: "PERIOD",
        entityId: locked, idempotencyKey: randomUUID() } });
      await tx.workloadPeriodLock.create({ data: { month: new Date(locked), openedAuditId: audit.id, reason: "Fixture lock" } });
      const blocked = await previewAccountingSwitch(tx, actor, { ...request, effectiveOn: through, requestKey: randomUUID(),
        expectedProgramVersion: returned.value.programVersion, expectedParticipationVersion: returned.value.participationVersion }, now);
      assert.deepEqual(blocked.ok ? null : blocked.code, "PERIOD_LOCKED");
      assert.equal(await tx.workloadAudit.count({ where: { entityId: f.programId, kind: "ACCOUNTING_SOURCE_SWITCHED" } }), 2);
      assert.ok(effective >= todayVN(now));
      throw rollback;
    }, { timeout: 25_000 }), (error) => error === rollback);
  });
});
