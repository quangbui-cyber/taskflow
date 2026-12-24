import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { loadTaskWithOwner } from "../lib/taskAccess";
import { applyAccountingSwitch, previewAccountingSwitch } from "../lib/workload/accountingSwitch";
import { buildCoverageCells, evaluateCoverage, type EffectiveTaskDay, type ResponsibilityDay } from "../lib/workload/coverage";
import { addProposalToDraft, applySelectedDraft, createDraft, createTaskPlanProposal, previewDraftSelection } from "../lib/workload/drafts";
import { calculateWorkload, summarizeWorkload, type AllocationDay } from "../lib/workload/engine";
import { loadCompanyWorkloadInputs } from "../lib/workload/loadData";
import { readTaskPlanning } from "../lib/workload/planningView";
import { resolveAppliedPlanAt } from "../lib/workload/revisionResolver";
import { setPeriodLock } from "../lib/workload/settings";
import { mutateTaskWithReview } from "../lib/workload/taskReview";
import { resolveEffortTemplate, type EffortTemplateCandidate } from "../lib/workload/templates";
import { addDays, eachDay, todayVN } from "../lib/workload/timelineDates";
import { getProjectTimeline } from "../lib/workload/timelineService";
import type { WorkloadPolicyPayload } from "../lib/workload/types";
import { withWorkloadDemo } from "../scripts/workload/demo.mjs";

const policy: WorkloadPolicyPayload = {
  monthlyPoints: [{ tier: "A", phase: "DELIVERY", sizingRole: "LEAD", intensity: "HEAVY", points: 10 }],
  actualCapacity: [], hoursToPoints: 1.5, calendarVersionIds: [], staffing: { allowedLevels: [] }, onboardingTemplates: [],
};
const person = { userId: "lead", role: "LEAD", intensity: "HEAVY", hasStaffHistory: true } as const;
const on = "2026-11-30";
const task = {
  taskId: "native-task", programId: "fixture", phase: "DELIVERY", on, tier: "A", programTypeCode: "MICE",
  scopeIds: ["scope"], planned: true, hasAppliedPlan: true, workTypeCode: "FLOW", executionParty: "COMPANY",
  status: "IN_PROGRESS", calendar: { versionId: "weekdays", effectiveFrom: "2026-01-01", weekdays: [1, 2, 3, 4, 5], exceptions: [] },
  policy, provisional: false, people: [person],
} satisfies EffectiveTaskDay;
const responsibility = { ...task, id: "execute", scopeId: "scope", kind: "EXECUTE", person } satisfies ResponsibilityDay;
const allocation = {
  on, programId: task.programId, participationId: "lead-allocation", phase: task.phase, layer: "CONFIRMED", tier: task.tier,
  assigneeKey: "PERSON:lead", userId: "lead", requiredLevel: "AM", role: person.role, intensity: person.intensity,
  adjustmentFactor: 1, source: "TASK", policy,
} satisfies AllocationDay;
const effort = {
  id: "flow-rate", programTypeCode: "GLOBAL", tier: "ANY", workTypeCode: "FLOW",
  role: person.role, intensity: person.intensity, startsOn: "2026-01-01", endsOn: null, hoursPerWorkingDay: 2,
} satisfies EffortTemplateCandidate;

test("CAL-01 CAL-02 CAL-03 flow conserves calendar points and working hours across the November boundary", () => {
  const total = calculateWorkload({ taskDays: [], responsibilityDays: [], templates: [], capacityDays: [],
    allocationDays: eachDay("2026-11-16", on).map((day) => ({ ...allocation, on: day, source: "TOTAL" })) });
  assert.ok(Math.abs(summarizeWorkload(total, "month")[0].load[0].knownPoints - 5) < 1e-10);
  const working = (end: string) => {
    const days = eachDay(on, end);
    return calculateWorkload({ taskDays: days.map((day) => ({ ...task, on: day, people: [person, person] })),
      responsibilityDays: days.map((day) => ({ ...responsibility, on: day })),
      templates: [effort], capacityDays: [], allocationDays: days.map((day) => ({ ...allocation, on: day })) });
  };
  const original = working("2026-12-01");
  assert.deepEqual(summarizeWorkload(original, "month").map(({ load }) => [load[0].hours, load[0].knownPoints]), [[2, 3], [2, 3]]);
  assert.equal(summarizeWorkload(original, "week")[0].load[0].hours, 4);
  assert.equal(summarizeWorkload(working("2026-12-03"), "week")[0].load[0].hours, 8);
  assert.equal(summarizeWorkload(working("2026-12-06"), "week")[0].load[0].hours, 10);
});

test("COV-01 TPL-01 borrowed supervision stays in the denominator and template ambiguity stays unknown", () => {
  const demands: ResponsibilityDay[] = [
    responsibility,
    { ...responsibility, id: "supervision", scopeId: "unlinked", kind: "REVIEW" },
  ];
  const templateKey = { ...effort, programTypeCode: task.programTypeCode, tier: task.tier };
  assert.equal(resolveEffortTemplate([effort], templateKey, on).status, "MATCHED");
  assert.equal(resolveEffortTemplate([], templateKey, on).status, "MISSING_TEMPLATE");
  assert.equal(resolveEffortTemplate([effort, { ...effort, id: "second" }], templateKey, on).status, "AMBIGUOUS_TEMPLATE");
  const known = evaluateCoverage(buildCoverageCells({ taskDays: [task], responsibilityDays: demands, templates: [effort] }));
  assert.deepEqual([known.numerator, known.denominator, known.status], [1, 2, "PARTIAL"]);
  assert.equal(known.missingCategories.MISSING_SCOPE_LINK, 1);
  assert.equal(known.knownTotal.hours, 2);
  assert.equal(known.completeTotal, null);
  const ambiguous = evaluateCoverage(buildCoverageCells({ taskDays: [task], responsibilityDays: demands,
    templates: [effort, { ...effort, id: "second" }] }));
  assert.equal(ambiguous.missingCategories.AMBIGUOUS_TEMPLATE, 1);
  assert.equal(ambiguous.completeTotal, null);
});

test("AUTH-01 AUTH-02 AUTH-03 DRAFT-01 VIEW-01 selected scope and current grants preserve Task identity and pending work", () =>
  withWorkloadDemo(async (tx, f) => {
    const on = todayVN();
    const beforeA = await tx.task.findUniqueOrThrow({ where: { id: f.taskA } });
    const beforeB = await tx.task.findUniqueOrThrow({ where: { id: f.taskB } });
    const quick = await loadTaskWithOwner(tx, f.quickTask);
    assert.ok(quick && quick.plannedStartOn === null);
    const command = (taskId: string, expectedPlanningVersion: number) => ({
      taskId, expectedPlanningVersion, requestKey: randomUUID(), effectiveOn: on,
      patch: { plannedStartOn: on, plannedEndOn: addDays(on, 3) },
    });
    const forbidden = await createTaskPlanProposal(tx, { id: f.adWithoutGrant }, command(f.taskA, beforeA.planningVersion));
    assert.equal(forbidden.ok ? null : forbidden.code, "FORBIDDEN");
    const actor = { id: f.managerA };
    const draft = await createDraft(tx, actor, { requestKey: randomUUID() });
    assert.ok(draft.ok);
    const admin = { id: f.admin };
    const ownDraft = await createDraft(tx, admin, { requestKey: randomUUID() });
    const own = await createTaskPlanProposal(tx, admin, command(f.taskA, beforeA.planningVersion));
    assert.ok(ownDraft.ok && own.ok);
    const self = await addProposalToDraft(tx, admin, { draftId: ownDraft.value.id, proposalId: own.value.id,
      expectedDraftVersion: ownDraft.value.version, requestKey: randomUUID() });
    assert.ok(self.ok);
    const selected = { draftId: ownDraft.value.id, expectedDraftVersion: self.value.draftVersion, selectedChangeIds: [self.value.id] };
    const selfPreview = await previewDraftSelection(tx, admin, selected);
    assert.ok(selfPreview.ok);
    assert.deepEqual(selfPreview.value.rejected.map(({ changeId }) => changeId), [self.value.id]);
    const selfApply = await applySelectedDraft(tx, admin, { ...selected, requestKey: randomUUID(), previewToken: selfPreview.value.hash });
    assert.equal(selfApply.ok, false);
    assert.equal(await tx.draftApproval.count({ where: { changeId: self.value.id } }), 0);

    const attach = (proposalId: string, expectedDraftVersion: number) => addProposalToDraft(tx, actor, {
      draftId: draft.value.id, proposalId, expectedDraftVersion, requestKey: randomUUID(),
    });
    const A = await createTaskPlanProposal(tx, { id: f.helper }, command(f.taskA, beforeA.planningVersion));
    const B = await createTaskPlanProposal(tx, { id: f.helper }, command(f.taskB, beforeB.planningVersion));
    assert.ok(A.ok && B.ok);
    assert.notEqual(beforeA.assigneeId, f.helper);
    const first = await attach(A.value.id, draft.value.version);
    assert.ok(first.ok);
    await tx.workloadProgramCoordinator.create({ data: { programId: f.programB, userId: actor.id } });
    const second = await attach(B.value.id, first.value.draftVersion);
    assert.ok(second.ok);
    assert.deepEqual(await tx.task.findUniqueOrThrow({ where: { id: f.taskA } }), beforeA);
    assert.deepEqual(await tx.task.findUniqueOrThrow({ where: { id: f.taskB } }), beforeB);
    const request = { draftId: draft.value.id, expectedDraftVersion: second.value.draftVersion,
      selectedChangeIds: [first.value.id, second.value.id] };
    const approvedByBoth = await previewDraftSelection(tx, actor, request);
    assert.ok(approvedByBoth.ok);
    await tx.workloadProgramCoordinator.deleteMany({ where: { programId: f.programB, userId: actor.id } });
    const preview = await previewDraftSelection(tx, actor, request);
    assert.ok(preview.ok);
    assert.deepEqual(preview.value.rejected.map(({ changeId }) => changeId), [second.value.id]);
    const staleToken = await applySelectedDraft(tx, actor, { ...request, requestKey: randomUUID(), previewToken: approvedByBoth.value.hash });
    assert.equal(staleToken.ok, false);
    const apply = { ...request, requestKey: randomUUID(), previewToken: preview.value.hash };
    const applied = await applySelectedDraft(tx, actor, apply);
    assert.ok(applied.ok);
    assert.equal(applied.value.status, "PARTIALLY_APPLIED");
    assert.deepEqual(await applySelectedDraft(tx, actor, apply), applied);
    assert.equal((await tx.draftChange.findUniqueOrThrow({ where: { id: second.value.id } })).status, "PENDING");
    assert.deepEqual(await tx.task.findUniqueOrThrow({ where: { id: f.taskB } }), beforeB);

    const native = await loadTaskWithOwner(tx, f.taskA);
    const plan = await readTaskPlanning(tx, actor, f.taskA, new Date());
    const timeline = await getProjectTimeline(tx, actor, { projectId: f.projectId, from: on, to: addDays(on, 7) });
    assert.ok(native && plan.ok && timeline.ok);
    const ganttTask = timeline.data.plans.find(({ taskId }) => taskId === native.id);
    assert.deepEqual([native.id, plan.value.taskId, ganttTask?.taskId], [f.taskA, f.taskA, f.taskA]);
    assert.equal(ganttTask?.plannedEndOn, addDays(on, 3));
    assert.deepEqual(native.dueDate, beforeA.dueDate);
    assert.equal((await resolveAppliedPlanAt(tx, f.taskA, on))?.id, applied.value.revisionIds[0]);
    const quickUpdate = await mutateTaskWithReview(tx, { id: f.lead }, { taskId: quick.id,
      expectedUpdatedAt: quick.updatedAt.toISOString(), data: { result: "Progress on unplanned task" }, status: "IN_PROGRESS" });
    assert.ok(quickUpdate.ok);
    assert.equal((await loadTaskWithOwner(tx, quick.id))?.plannedStartOn, null);
  }));

test("CAL-04 COV-02 actual calculation follows both confirmed effective dates and never falls back on partial data", () =>
  withWorkloadDemo(async (tx, f) => {
    const today = todayVN();
    const start = addDays(today, 4);
    const reverse = addDays(start, 1);
    const end = addDays(start, 2);
    const prior = addDays(start, -1);
    const actor = { id: f.admin };
    const participant = await tx.workloadParticipation.findFirstOrThrow({ where: { programId: f.programId, userId: f.lead } });
    const scope = await tx.workloadScope.findFirstOrThrow({ where: { programId: f.programId } });
    const changed = await tx.workloadProgram.update({ where: { id: f.programId }, data: { tier: "A" } });
    await tx.participationSegment.updateMany({ where: { participationId: participant.id }, data: { startsOn: new Date(prior), endsOn: new Date(end) } });
    await tx.workloadStaffLevelHistory.create({ data: { userId: f.lead, startsOn: new Date(prior), level: "AM" } });
    await tx.scopeResponsibility.create({ data: { scopeId: scope.id, participationId: participant.id, kind: "EXECUTE",
      startsOn: new Date(prior), endsOn: new Date(end) } });
    await tx.workCalendarVersion.create({ data: { projectId: f.projectId, effectiveFrom: new Date(prior), version: 1,
      weekdays: [1, 2, 3, 4, 5, 6, 7], exceptions: [] } });
    const version = (await tx.workloadPolicyVersion.aggregate({ _max: { version: true } }))._max.version ?? 0;
    await tx.workloadPolicyVersion.create({ data: { version: version + 1, effectiveFrom: new Date(prior), payload: policy } });
    await tx.effortTemplateVersion.create({ data: { programTypeCode: "GLOBAL", tier: "ANY", workTypeCode: f.programId,
      role: "LEAD", intensity: "HEAVY", startsOn: new Date(prior), hoursPerWorkingDay: 2 } });
    const active = await resolveAppliedPlanAt(tx, f.taskA, prior);
    const quick = await resolveAppliedPlanAt(tx, f.quickTask, prior);
    assert.ok(active && quick);
    await tx.taskPlanRevision.update({ where: { id: active.id }, data: {
      plannedStartOn: new Date(prior), plannedEndOn: new Date(end), workTypeCode: f.programId,
      participantsSnapshot: [], // The explicit non-primary participant is tested in the separate draft flow.
    } });
    await tx.taskPlanRevision.update({ where: { id: quick.id }, data: {
      plannedStartOn: new Date(addDays(end, 1)), plannedEndOn: new Date(addDays(end, 1)),
    } });
    const request = { programId: f.programId, participationId: participant.id, expectedProgramVersion: changed.version,
      expectedParticipationVersion: participant.version, effectiveOn: start, target: "TASK" as const, requestKey: randomUUID() };
    const preview = await previewAccountingSwitch(tx, actor, request);
    assert.ok(preview.ok && preview.value.canApply);
    const applied = await applyAccountingSwitch(tx, actor, { ...request, previewToken: preview.value.hash });
    assert.ok(applied.ok);
    const readActual = async (from = prior) => {
      const inputs = await loadCompanyWorkloadInputs(tx, actor, { from, to: end, asOf: new Date(), programIds: [f.programId] });
      assert.ok(inputs.ok);
      return calculateWorkload(inputs);
    };
    assert.deepEqual((await readActual()).daily.map(({ source }) => source), ["TOTAL", "TASK", "TASK", "TASK"]);
    await tx.taskPlanRevision.update({ where: { id: quick.id }, data: { plannedStartOn: null, plannedEndOn: null } });
    const partial = await readActual(start);
    assert.equal(partial.daily[0].source, "TASK");
    assert.equal(partial.daily[0].completePoints, null);
    assert.equal(partial.daily[0].hours, 2);

    const back = { ...request, target: "TOTAL" as const, effectiveOn: reverse, requestKey: randomUUID(),
      expectedProgramVersion: applied.value.programVersion, expectedParticipationVersion: applied.value.participationVersion };
    const simulation = await previewAccountingSwitch(tx, actor, back);
    assert.ok(simulation.ok && simulation.value.canApply);
    const confirmed = await applyAccountingSwitch(tx, actor, { ...back, previewToken: simulation.value.hash });
    assert.ok(confirmed.ok);
    const actual = await readActual();
    assert.deepEqual(actual.daily.map(({ source }) => source), ["TOTAL", "TASK", "TOTAL", "TOTAL"]);
    assert.ok((await setPeriodLock(tx, actor, { month: start.slice(0, 7), reason: "Flow fixture", requestKey: randomUUID() })).ok);
    const locked = await previewAccountingSwitch(tx, actor, { ...request, requestKey: randomUUID(),
      expectedProgramVersion: confirmed.value.programVersion, expectedParticipationVersion: confirmed.value.participationVersion });
    assert.equal(locked.ok ? null : locked.code, "PERIOD_LOCKED");
    assert.deepEqual((await readActual()).daily.map(({ source }) => source), actual.daily.map(({ source }) => source));
  }));
