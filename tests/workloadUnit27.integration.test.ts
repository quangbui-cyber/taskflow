import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { applyAccountingSwitch, previewAccountingSwitch, type AccountingSwitchRequest } from "../lib/workload/accountingSwitch";
import { previewChanges } from "../lib/workload/preview";
import { resolveAppliedPlanAt } from "../lib/workload/revisionResolver";
import { addDays } from "../lib/workload/timelineDates";
import { approveActivationFixture } from "./helpers/workloadActivationFixture";
import { withWorkloadSupportFixture } from "./helpers/workloadSupportFixture";
import { assertWorkloadDatabaseIdentity } from "./helpers/workloadTestDb";

test("preview sums the affected person across teams and leaves a due approval and native task untouched", async () => {
  await withWorkloadSupportFixture(async (f) => {
    const on = f.effectiveOn;
    const next = addDays(on, 1);
    const now = new Date(on + "T08:00:00+07:00");
    const [task, other] = f.tasks;
    const rollback = new Error("Rollback cross-team preview fixture");
    await assert.rejects(f.db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      const nativeNow = await tx.task.findUniqueOrThrow({ where: { id: task.id } });
      const baseline = await resolveAppliedPlanAt(tx, task.id, on);
      const unplaced = await resolveAppliedPlanAt(tx, other.id, on);
      assert.ok(baseline && unplaced);
      await tx.taskPlanRevision.update({ where: { id: baseline.id }, data: {
        plannedStartOn: new Date(on), plannedEndOn: new Date(on), workTypeCode: f.programId,
      } });
      await tx.taskPlanRevision.update({ where: { id: unplaced.id }, data: {
        plannedStartOn: new Date(addDays(next, 2)), plannedEndOn: new Date(addDays(next, 2)),
      } });
      const future = await approveActivationFixture(tx, { taskId: task.id, authorId: f.lead, approverId: f.admin, on, end: next });
      await tx.workloadProgram.update({ where: { id: f.programId }, data: { tier: "A" } });
      await tx.workloadStaffLevelHistory.create({ data: { userId: f.lead, startsOn: new Date(on), level: "AM" } });
      await tx.workCalendarVersion.create({ data: { projectId: f.projectId, version: 1, effectiveFrom: new Date(on),
        weekdays: [1, 2, 3, 4, 5, 6, 7], exceptions: [] } });
      await tx.effortTemplateVersion.create({ data: { programTypeCode: "GLOBAL", tier: "ANY", startsOn: new Date(on),
        workTypeCode: f.programId, role: "LEAD", intensity: "HEAVY", hoursPerWorkingDay: 2 } });
      await tx.accountingSourceInterval.create({ data: { participationId: f.primary.id,
        source: "TASK", startsOn: new Date(on), endsOn: new Date(next) } });
      await tx.scopeResponsibility.create({ data: { scopeId: f.scope.id, participationId: f.primary.id, kind: "EXECUTE",
        startsOn: new Date(on), endsOn: new Date(next) } });
      const version = (await tx.workloadPolicyVersion.aggregate({ _max: { version: true } }))._max.version ?? 0;
      await tx.workloadPolicyVersion.create({ data: { version: version + 1, effectiveFrom: new Date(on),
        payload: { monthlyPoints: [{ tier: "A", phase: "DELIVERY", sizingRole: "LEAD", intensity: "HEAVY", points: 31 }],
          actualCapacity: [], calendarVersionIds: [], hoursToPoints: 0.5, staffing: { allowedLevels: [] }, onboardingTemplates: [] } } });
      const team = await tx.salesTeam.create({ data: { name: randomUUID() } });
      const otherProject = await tx.project.create({ data: { ownerId: f.admin,
        name: "Restricted project name fixture", revenue: 515158822 } });
      const key = randomUUID();
      const outside = await tx.workloadProgram.create({ data: { canonicalKey: key, tier: "A", teamId: team.id } });
      await tx.sourceBinding.create({ data: { kind: "PROJECT", phase: "DELIVERY", layer: "CONFIRMED",
        sourceId: otherProject.id, effectiveFrom: new Date(on), programId: outside.id } });
      const outsideAssignment = await tx.workloadParticipation.create({ data: { programId: outside.id, phase: "DELIVERY",
        userId: f.lead, assigneeKey: "PERSON:" + f.lead, requiredLevel: "AM" } });
      await tx.participationSegment.create({ data: { participationId: outsideAssignment.id, startsOn: new Date(on),
        endsOn: new Date(next), sizingRole: "LEAD", intensity: "HEAVY" } });
      const change = { id: randomUUID(), taskId: task.id, effectiveOn: on,
        patch: { plannedStartOn: next, plannedEndOn: next } };
      const request = { changes: [change], selectedIds: [change.id], from: on, to: next, asOf: now };
      const result = await previewChanges(tx, { id: f.lead }, request);
      assert.ok(result.ok);
      const baselineOutside = 31 / new Date(Date.UTC(Number(on.slice(0, 4)), Number(on.slice(5, 7)), 0)).getUTCDate();
      const row = result.value.comparison[0];
      assert.equal(row.userId, f.lead);
      assert.equal(row.before[0].load[0].knownPoints, baselineOutside + 1);
      assert.equal(row.proposed[0].load[0].knownPoints, baselineOutside);
      assert.equal(result.value.label, "PROPOSED");
      assert.ok(!JSON.stringify(result.value).includes("Restricted project name fixture"));
      assert.ok(!JSON.stringify(result.value).includes("515158822"));
      assert.equal((await tx.taskPlanRevision.findUniqueOrThrow({ where: { id: future } })).status, "APPROVED_FUTURE");
      assert.deepEqual(await tx.task.findUniqueOrThrow({ where: { id: task.id } }), nativeNow);
      assert.equal(await tx.workloadAudit.count({ where: { entityId: future, kind: "REVISION_ACTIVATED" } }), 0);
      const forbidden = await previewChanges(tx, { id: f.reviewer }, request);
      assert.deepEqual(forbidden.ok ? null : forbidden.code, "FORBIDDEN");
      throw rollback;
    }, { timeout: 25_000 }), (error) => error === rollback);
  });
});

test("competing confirmations keep one source and recheck the native source after preview", async () => {
  await withWorkloadSupportFixture(async (f) => {
    const from = f.effectiveOn;
    const through = f.endsOn;
    const now = new Date();
    const policyId = randomUUID();
    const levelId = randomUUID();
    const request: AccountingSwitchRequest = { programId: f.programId, participationId: f.primary.id,
      expectedProgramVersion: f.scope.programVersion, expectedParticipationVersion: f.primary.version,
      effectiveOn: from, target: "TOTAL", requestKey: randomUUID() };
    // This case needs two committed connections. Fixture cleanup targets only the rows below and runs under the DB guard.
    try {
      await f.db.$transaction(async (tx) => {
        await assertWorkloadDatabaseIdentity(tx);
        const version = (await tx.workloadPolicyVersion.aggregate({ _max: { version: true } }))._max.version ?? 0;
        await tx.workloadPolicyVersion.create({ data: { id: policyId, version: version + 1, effectiveFrom: new Date(from),
          payload: { monthlyPoints: [{ tier: "A", phase: "DELIVERY", sizingRole: "LEAD", intensity: "HEAVY", points: 31 }],
            actualCapacity: [], calendarVersionIds: [], hoursToPoints: 0.5, staffing: { allowedLevels: [] }, onboardingTemplates: [] } } });
        await tx.workloadStaffLevelHistory.create({ data: { id: levelId, userId: f.lead, startsOn: new Date(from), level: "AM" } });
        await tx.workloadProgram.update({ where: { id: f.programId }, data: { tier: "A" } });
        await tx.accountingSourceInterval.create({ data: { participationId: f.primary.id, source: "TASK",
          startsOn: new Date(addDays(from, -2)), endsOn: new Date(through) } });
        await tx.workloadProgramCoordinator.create({ data: { programId: f.programId, userId: f.helper } });
      });
      const coordinator = { id: f.helper };
      const proposed = await previewAccountingSwitch(f.db, coordinator, request, now);
      assert.ok(proposed.ok && proposed.value.canApply);
      await f.db.$transaction(async (tx) => {
        await assertWorkloadDatabaseIdentity(tx);
        await tx.projectMember.delete({ where: { projectId_userId: { projectId: f.projectId, userId: f.helper } } });
      });
      const forbidden = await applyAccountingSwitch(f.db, coordinator, { ...request, previewToken: proposed.value.hash }, now);
      assert.deepEqual(forbidden.ok ? null : forbidden.code, "FORBIDDEN");
      assert.equal(await f.db.workloadAudit.count({ where: { entityId: f.programId, kind: "ACCOUNTING_SOURCE_SWITCHED" } }), 0);
      const actor = { id: f.admin };
      const allowed = await previewAccountingSwitch(f.db, actor, request, now);
      assert.ok(allowed.ok && allowed.value.canApply);
      const confirmation = { ...request, previewToken: allowed.value.hash };
      const results = await Promise.all([
        applyAccountingSwitch(f.db, actor, confirmation, now),
        applyAccountingSwitch(f.db, actor, { ...confirmation, requestKey: randomUUID() }, now),
      ]);
      assert.equal(results.filter(({ ok }) => ok).length, 1);
      assert.equal(results.filter((row) => !row.ok && row.code === "STALE").length, 1);
      const intervals = await f.db.accountingSourceInterval.findMany({ where: { participationId: f.primary.id },
        orderBy: { startsOn: "asc" } });
      assert.deepEqual(intervals.map(({ source, startsOn, endsOn }) =>
        [source, startsOn.toISOString().slice(0, 10), endsOn.toISOString().slice(0, 10)]), [
        ["TASK", addDays(from, -2), addDays(from, -1)], ["TOTAL", from, through],
      ]);
      assert.equal(await f.db.workloadAudit.count({ where: { entityId: f.programId, kind: "ACCOUNTING_SOURCE_SWITCHED" } }), 1);
    } finally {
      await f.db.$transaction(async (tx) => {
        await assertWorkloadDatabaseIdentity(tx);
        await tx.accountingSourceInterval.deleteMany({ where: { participationId: f.primary.id, participation: { programId: f.programId } } });
        await tx.workloadStaffLevelHistory.deleteMany({ where: { id: levelId, userId: f.lead } });
        if (await tx.workloadPolicyVersion.findUnique({ where: { id: policyId }, select: { id: true } })) {
          await tx.$executeRaw`ALTER TABLE "WorkloadPolicyVersion" DISABLE TRIGGER "WorkloadPolicyVersion_immutable"`;
          await tx.workloadPolicyVersion.delete({ where: { id: policyId } });
          await tx.$executeRaw`ALTER TABLE "WorkloadPolicyVersion" ENABLE TRIGGER "WorkloadPolicyVersion_immutable"`;
        }
      });
    }
  });
});
