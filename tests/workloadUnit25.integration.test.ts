import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Prisma } from "@prisma/client";
import { buildCoverageCells, evaluateCoverage, summarizeCoveragePeriods } from "../lib/workload/coverage";
import { loadCompanyWorkloadInputs } from "../lib/workload/loadData";
import { resolveAppliedPlanAt } from "../lib/workload/revisionResolver";
import { addDays, startOfWeek, todayVN } from "../lib/workload/timelineDates";
import { approveActivationFixture } from "./helpers/workloadActivationFixture";
import { withWorkloadSupportFixture } from "./helpers/workloadSupportFixture";
import { assertWorkloadDatabaseIdentity } from "./helpers/workloadTestDb";

const clock = (day: string, time: string) => new Date(day + "T" + time + "+07:00");

test("official load preserves VN daily state and party, counts distinct people, and reports missing supervision", async () => {
  await withWorkloadSupportFixture(async (f) => {
    const on = startOfWeek(addDays(f.effectiveOn, 6));
    const waiting = addDays(on, 1);
    const changes = addDays(on, 2);
    const external = addDays(on, 3);
    const [actual, unplaced] = f.tasks;
    const ids = Array.from({ length: 10 }, () => randomUUID());
    const [policyId, calendarId, rateId, historyId, waitingId, reworkId, execId, reviewId, switchedId, sourceId] = ids;
    const request = { from: on, to: external, asOf: clock(external, "10:00:00"), programIds: [f.programId] };
    const rollback = new Error("Rollback isolated configuration test");
    await assert.rejects(f.db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      const level = await tx.workloadStaffLevelHistory.create({ data: { id: historyId, userId: f.lead,
        level: "AM", startsOn: new Date(on) } });
      assert.equal(level.userId, f.lead);
      await tx.workCalendarVersion.create({ data: { id: calendarId, projectId: f.projectId, version: 1,
        effectiveFrom: new Date(on), weekdays: [1, 2, 3, 4, 5], exceptions: [] } });
      const version = await tx.workloadPolicyVersion.aggregate({ _max: { version: true } });
      await tx.workloadPolicyVersion.create({ data: {
        id: policyId, version: (version._max.version ?? 0) + 1, effectiveFrom: new Date(on),
        payload: { hoursToPoints: 0.5, monthlyPoints: [], actualCapacity: [], calendarVersionIds: [calendarId],
          staffing: { allowedLevels: [] }, onboardingTemplates: [] },
      } });
      await tx.effortTemplateVersion.create({ data: { id: rateId, programTypeCode: "OTHER",
        workTypeCode: f.programId, role: "LEAD", tier: "ANY", intensity: "HEAVY", startsOn: new Date(on), hoursPerWorkingDay: 2 } });
      const official = await resolveAppliedPlanAt(tx, actual.id, on);
      assert.ok(official);
      const partySnapshot = { projectId: f.projectId, assigneeId: f.lead };
      const snap = [{ userId: f.lead, role: "LEAD", intensity: "HEAVY", templateOverrideId: null, overrideReason: null, intervals: [] }];
      await tx.taskPlanRevision.update({ where: { id: official.id }, data: {
        plannedStartOn: new Date(on), plannedEndOn: new Date(external), validTo: new Date(changes), workTypeCode: f.programId,
        participantsSnapshot: snap, executionParty: "COMPANY",
      } });
      await tx.taskPlanRevision.create({ data: {
        id: switchedId, taskId: actual.id, liveTaskId: actual.id, executionParty: "CLIENT", externalPartyName: "Private company name",
        plannedStartOn: new Date(on), plannedEndOn: new Date(external), workTypeCode: f.programId, basePlanningVersion: 0,
        proposedFrom: new Date(external), validFrom: new Date(external), activatedOn: new Date(external),
        participantsSnapshot: snap, baseRelevantSnapshot: partySnapshot, provenance: "NEW_TASK", status: "APPLIED",
      } });
      const stable = { taskId: actual.id, liveTaskId: actual.id, reviewCycleId: waitingId, reviewStartedAt: clock(waiting, "00:05:00") };
      await tx.taskReviewTransition.createMany({ data: [
        { ...stable, id: waitingId, actorId: f.lead, fromStatus: "IN_PROGRESS", toStatus: "WAITING_APPROVAL",
          recordedAt: clock(waiting, "00:05:00"), taskUpdatedAt: clock(waiting, "00:05:00"), idempotencyKey: waitingId },
        { ...stable, id: reworkId, actorId: f.admin, fromStatus: "WAITING_APPROVAL", toStatus: "CHANGES_REQUESTED",
          recordedAt: clock(changes, "00:05:00"), taskUpdatedAt: clock(changes, "00:05:00"), idempotencyKey: reworkId },
      ] });
      await tx.scopeResponsibility.createMany({ data: [
        { id: execId, scopeId: f.scope.id, participationId: f.primary.id, kind: "EXECUTE",
          startsOn: new Date(on), endsOn: new Date(external) },
        { id: reviewId, scopeId: f.scope.id, participationId: f.primary.id, kind: "REVIEW",
          startsOn: new Date(external), endsOn: new Date(external) },
      ] });
      await tx.accountingSourceInterval.deleteMany({ where: { participationId: f.primary.id } });
      await tx.accountingSourceInterval.create({ data: { id: sourceId, participationId: f.primary.id,
        source: "TASK", startsOn: new Date(on), endsOn: new Date(external) } });
      // Deliberately diverge from the official snapshot so reading mutable Task fields would fail this oracle.
      await tx.task.update({ where: { id: actual.id }, data: { plannedStartOn: new Date("2037-01-01"), plannedEndOn: new Date("2037-01-01"),
        status: "IN_PROGRESS", executionParty: "COMPANY", workTypeCode: null, assigneeId: f.helper } });
      const data = await loadCompanyWorkloadInputs(tx, { id: f.lead }, request);
      assert.ok(data.ok);
      const measured = data.taskDays.filter(({ taskId }) => taskId === actual.id);
      assert.deepEqual(measured.map(({ executionParty }) => executionParty), ["COMPANY", "COMPANY", "COMPANY", "CLIENT"]);
      assert.deepEqual(measured.map(({ status }) => status), [null, "WAITING_APPROVAL", "CHANGES_REQUESTED", "CHANGES_REQUESTED"]);
      assert.deepEqual(measured.map(({ people }) => people.map(({ userId }) => userId)), [[f.lead], [f.lead], [f.lead], [f.lead]]);
      assert.deepEqual(measured.map(({ provisional }) => provisional), [false, false, false, true]);
      assert.ok(data.taskDays.some(({ taskId, planned }) => taskId === unplaced.id && !planned));
      assert.deepEqual(data.forecastTaskDays, []);
      assert.ok(!JSON.stringify(data.taskDays).includes("Private company name"));
      const cells = buildCoverageCells(data);
      assert.deepEqual(summarizeCoveragePeriods(cells, "day").map(({ knownTotal }) => knownTotal.hours), [2, 0, 2, 2]);
      const coverage = evaluateCoverage(cells);
      assert.equal(coverage.status, "PARTIAL");
      assert.equal(coverage.missingCategories.MISSING_PLANNED_DATES, 1);
      assert.equal(coverage.completeTotal, null);
      assert.deepEqual(coverage.knownTotal, { hours: 6, points: 3 });
      assert.equal(data.programs[0].participations[0].sourceIntervals[0].source, "TASK");
      throw rollback;
    }, { timeout: 25_000 }), (error) => error === rollback);
  });
});

test("future revision is forecast only; revoked approver keeps baseline and denied reads add no activation", async () => {
  await withWorkloadSupportFixture(async (f) => {
    const task = f.tasks[0];
    const from = addDays(f.effectiveOn, -1);
    const to = f.effectiveOn;
    const revision = await f.db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      const old = await resolveAppliedPlanAt(tx, task.id, from);
      assert.ok(old);
      await tx.taskPlanRevision.update({ where: { id: old.id }, data: { plannedStartOn: new Date(from), plannedEndOn: new Date(to),
        participantsSnapshot: Prisma.JsonNull } });
      return approveActivationFixture(tx, { taskId: task.id, authorId: f.lead, approverId: f.admin, on: to, end: to });
    }, { timeout: 25_000 });
    const request = { from, to, programIds: [f.programId], asOf: clock(todayVN(), "08:00:00") };
    const scheduled = await loadCompanyWorkloadInputs(f.db, { id: f.lead }, request);
    assert.ok(scheduled.ok);
    assert.deepEqual(scheduled.forecastTaskDays.map(({ revisionId, label }) => [revisionId, label]), [[revision, "PLANNED_NOT_APPLIED"]]);
    assert.deepEqual(scheduled.taskDays.filter(({ taskId }) => taskId === task.id).map(({ on }) => on), [from, to]);
    const due = { ...request, asOf: clock(to, "08:00:00") };
    const denied = await loadCompanyWorkloadInputs(f.db, { id: randomUUID() }, due);
    assert.equal(denied.ok, false);
    assert.equal((await f.db.taskPlanRevision.findUniqueOrThrow({ where: { id: revision } })).status, "APPROVED_FUTURE");
    await f.db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      await tx.user.update({ where: { id: f.admin }, data: { isActive: false } });
    });
    const resolved = await loadCompanyWorkloadInputs(f.db, { id: f.lead }, due);
    assert.ok(resolved.ok);
    assert.deepEqual(resolved.forecastTaskDays, []);
    assert.deepEqual(resolved.taskDays.filter(({ taskId }) => taskId === task.id).map(({ on }) => on), [from, to]);
    assert.equal((await f.db.taskPlanRevision.findUniqueOrThrow({ where: { id: revision } })).status, "NEEDS_REVIEW");
    assert.equal((await f.db.task.findUniqueOrThrow({ where: { id: task.id } })).planningVersion, task.planningVersion);
    assert.equal(await f.db.workloadAudit.count({ where: { entityId: revision, kind: "REVISION_ACTIVATED" } }), 0);
  });
});
