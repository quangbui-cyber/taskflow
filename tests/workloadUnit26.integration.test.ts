import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { calculateWorkload, summarizeWorkload } from "../lib/workload/engine";
import { loadCompanyWorkloadInputs } from "../lib/workload/loadData";
import { resolveAppliedPlanAt } from "../lib/workload/revisionResolver";
import { addDays, endOfMonth, startOfMonth, todayVN } from "../lib/workload/timelineDates";
import { isClosedTaskStatus } from "../lib/types";
import { withWorkloadSupportFixture } from "./helpers/workloadSupportFixture";
import { assertWorkloadDatabaseIdentity } from "./helpers/workloadTestDb";

const inVN = (on: string, time = "08:00:00") => new Date(on + "T" + time + "+07:00");

test("two review cycles across months retain official effort, one source per day and locked configuration", async () => {
  await withWorkloadSupportFixture(async (f) => {
    const last = endOfMonth(addDays(todayVN(), 10));
    const from = addDays(last, -1);
    const first = addDays(last, 1);
    const second = addDays(last, 2);
    const to = addDays(last, 3);
    const [task, other] = f.tasks;
    const rollback = new Error("Rollback isolated engine fixture");
    await assert.rejects(f.db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      await tx.workloadProgram.update({ where: { id: f.programId }, data: { tier: "A" } });
      await tx.participationSegment.updateMany({ where: { id: { in: f.primary.segmentIds }, participationId: f.primary.id },
        data: { startsOn: new Date(from), endsOn: new Date(to) } });
      await tx.accountingSourceInterval.createMany({ data: [
        { participationId: f.primary.id, source: "TOTAL", startsOn: new Date(from), endsOn: new Date(from) },
        { participationId: f.primary.id, source: "TASK", startsOn: new Date(last), endsOn: new Date(to) },
      ] });
      await tx.workloadStaffLevelHistory.create({ data: { userId: f.lead, level: "AM", startsOn: new Date(from) } });
      await tx.workCalendarVersion.create({ data: { projectId: f.projectId, version: 1, weekdays: [1, 2, 3, 4, 5, 6, 7],
        exceptions: [], effectiveFrom: new Date(from), publishedAt: inVN(from) } });
      const context = { workTypeCode: f.programId, programTypeCode: "OTHER", role: "LEAD" as const, tier: "A",
        intensity: "HEAVY" as const, startsOn: new Date(from) };
      await tx.effortTemplateVersion.create({ data: { ...context, programTypeCode: "GLOBAL", tier: "ANY", hoursPerWorkingDay: 2, publishedAt: inVN(from) } });
      const old = await resolveAppliedPlanAt(tx, task.id, from);
      const untouched = await resolveAppliedPlanAt(tx, other.id, from);
      assert.ok(old && untouched);
      await tx.taskPlanRevision.update({ where: { id: old.id }, data: {
        plannedStartOn: new Date(from), plannedEndOn: new Date(to), workTypeCode: f.programId, participantsSnapshot: [{
          userId: f.lead, role: "LEAD", intensity: "HEAVY", templateOverrideId: null, overrideReason: null, intervals: [],
        }],
      } });
      await tx.taskPlanRevision.update({ where: { id: untouched.id }, data: {
        plannedStartOn: new Date(addDays(to, 2)), plannedEndOn: new Date(addDays(to, 2)),
      } });
      await tx.scopeResponsibility.create({ data: { scopeId: f.scope.id, participationId: f.primary.id,
        kind: "EXECUTE", startsOn: new Date(from), endsOn: new Date(to) } });
      const points = Number(last.slice(-2));
      const payload = { monthlyPoints: [{ tier: "A", phase: "DELIVERY", sizingRole: "LEAD", intensity: "HEAVY", points }],
        actualCapacity: [], calendarVersionIds: [], hoursToPoints: 0.5, staffing: { allowedLevels: [] }, onboardingTemplates: [] };
      const baselineVersion = (await tx.workloadPolicyVersion.aggregate({ _max: { version: true } }))._max.version ?? 0;
      await tx.workloadPolicyVersion.create({ data: { version: baselineVersion + 1, effectiveFrom: new Date(from),
        publishedAt: inVN(from), payload } });
      const sequence = [
        { start: last, end: first, entry: "IN_PROGRESS" },
        { start: second, end: to, entry: "CHANGES_REQUESTED" },
      ];
      for (const cycle of sequence) {
        const reviewCycleId = randomUUID();
        const reviewStartedAt = inVN(cycle.start, "23:55:00");
        const returnedAt = inVN(cycle.end, "00:05:00");
        const common = { taskId: task.id, liveTaskId: task.id, reviewCycleId, reviewStartedAt };
        await tx.taskReviewTransition.createMany({ data: [
          { ...common, actorId: f.lead, fromStatus: cycle.entry, toStatus: "WAITING_APPROVAL",
            recordedAt: reviewStartedAt, taskUpdatedAt: reviewStartedAt, idempotencyKey: randomUUID() },
          { ...common, actorId: f.admin, fromStatus: "WAITING_APPROVAL", toStatus: "CHANGES_REQUESTED",
            recordedAt: returnedAt, taskUpdatedAt: returnedAt, idempotencyKey: randomUUID() },
        ] });
      }
      const lockedAt = inVN(first, "01:00:00");
      const lock = await tx.workloadAudit.create({ data: {
        entityId: startOfMonth(last), kind: "PERIOD_LOCKED", entityType: "PERIOD", actorId: f.admin,
        idempotencyKey: randomUUID(), createdAt: lockedAt,
      } });
      await tx.workloadPeriodLock.create({ data: { month: new Date(startOfMonth(last)), openedAuditId: lock.id,
        reason: "Fixture period lock" } });
      await tx.workloadPolicyVersion.create({ data: { version: baselineVersion + 2, effectiveFrom: new Date(from),
        publishedAt: inVN(first, "01:30:00"), payload: { ...payload, hoursToPoints: 1.5, monthlyPoints: [{ ...payload.monthlyPoints[0], points: 300 }] } } });
      await tx.effortTemplateVersion.create({ data: { ...context, endsOn: new Date(last),
        hoursPerWorkingDay: 20, publishedAt: inVN(first, "01:30:00") } });
      const data = await loadCompanyWorkloadInputs(tx, { id: f.lead }, { from, to, asOf: inVN(to), programIds: [f.programId] });
      assert.ok(data.ok);
      const result = calculateWorkload(data);
      assert.deepEqual(result.daily.map(({ source, hours, points }) => [source, hours, points]), [
        ["TOTAL", null, 1], ["TASK", 0, 0], ["TASK", 2, 3], ["TASK", 0, 0], ["TASK", 2, 3],
      ]);
      const totals = summarizeWorkload(result, "month").map(({ load }) => [load[0].knownPoints, load[0].hours]);
      assert.deepEqual(totals, [[1, 0], [6, 4]]);
      assert.deepEqual(data.taskDays.filter(({ taskId }) => taskId === task.id)
        .map(({ status }) => status && isClosedTaskStatus(status)), [null, false, false, false, false]);
      const closedRequest = { from, to: last, asOf: inVN(to), programIds: [f.programId] };
      const frozen = await loadCompanyWorkloadInputs(tx, { id: f.lead }, closedRequest);
      assert.ok(frozen.ok);
      const lockedResult = calculateWorkload(frozen);
      assert.deepEqual(lockedResult.daily, result.daily.filter(({ on }) => on <= last));
      assert.equal(lockedResult.coverage.knownTotal.hours, 2);
      throw rollback;
    }, { timeout: 25_000 }), (error) => error === rollback);
  });
});
