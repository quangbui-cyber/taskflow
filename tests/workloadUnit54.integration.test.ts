import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { addProposalToDraft, applySelectedDraft, createDraft, previewDraftSelection } from "../lib/workload/drafts";
import { loadCompanyWorkloadInputs } from "../lib/workload/loadData";
import { saveMilestoneConstraintTx } from "../lib/workload/milestoneConstraints";
import { activateDueRevisionTx } from "../lib/workload/revisionActivation";
import { recordNewTaskRevisionsTx } from "../lib/workload/revisionBootstrap";
import { proposeDependencyChange, validateDependencyProposalTx } from "../lib/workload/scheduling";
import { lockWorkloadSettingsTx, setPeriodLock } from "../lib/workload/settings";
import { addSubtask, applyTaskTemplate, getTaskSteps, reorderSteps, setStepParent } from "../lib/workload/taskStepsService";
import { addDays, endOfMonth, todayVN } from "../lib/workload/timelineDates";
import { getProjectTimeline, saveDependencyStageA } from "../lib/workload/timelineService";
import { withReviewTransaction } from "./helpers/workloadReviewFixture";
import { withWorkloadSupportFixture } from "./helpers/workloadSupportFixture";
import { createWorkloadTestDb } from "./helpers/workloadTestDb";

function code(result: { ok: true } | { ok: false; code: string }) {
  return result.ok ? "OK" : result.code;
}

test("structure checks both endpoints and reorder preserves state with atomic full-set validation", () =>
  withReviewTransaction(async (tx, ids) => {
    process.env.WORKLOAD_PLANNING_ENABLED = "false";
    const actor = { id: ids.admin };
    const create = (title: string, projectId = ids.project) => tx.task.create({
      data: { id: randomUUID(), projectId, title, creatorId: ids.admin, assigneeId: ids.lead },
    });
    const [parent, other, child, spare] = await Promise.all(["A", "B", "C", "D"].map((title) => create(title)));
    const foreignProject = await tx.project.create({ data: { id: randomUUID(), ownerId: ids.admin, name: "Other" } });
    const foreign = await create("Foreign", foreignProject.id);
    const crm = await tx.client.create({ data: { id: randomUUID(), name: "CRM" } });
    const crmTask = await tx.task.create({ data: { id: randomUUID(), clientId: crm.id, creatorId: ids.admin, title: "CRM" } });
    const today = todayVN();
    const calendar = await tx.workCalendarVersion.create({ data: {
      projectId: ids.project, version: 1, effectiveFrom: new Date(today), publishedAt: new Date(),
      weekdays: [1, 2, 3, 4, 5], exceptions: [],
    } });
    const milestone = await tx.projectMilestone.create({ data: { projectId: ids.project, title: "Launch", onDate: new Date(today) } });
    const change = (taskId: string, parentTaskId: string | null) => setStepParent(tx, actor, { taskId, parentTaskId });
    const edgeInput = { predecessorId: other.id, successorId: parent.id, type: "FS", lagWorkingDays: 0 } as const;
    const constraint = { taskId: parent.id, milestoneId: milestone.id, boundary: "FINISH", relation: "ON_OR_BEFORE" } as const;
    assert.ok((await saveDependencyStageA(tx, actor, edgeInput)).ok);
    assert.ok((await saveMilestoneConstraintTx(tx, actor, constraint)).ok);
    const blocked = await addSubtask(tx, actor, { parentTaskId: parent.id, title: "Denied" });
    assert.equal(code(blocked), "HAS_DEPENDENCIES");
    assert.ok(!blocked.ok);
    assert.deepEqual(blocked.blockers, ["Phụ thuộc B → A", "Mốc Launch"]);
    assert.equal(code(await applyTaskTemplate(tx, actor, { taskId: parent.id, templateId: "unused", templateVersion: 1,
      stepKeys: ["s"], assignees: {} })), "HAS_DEPENDENCIES");
    assert.equal(code(await change(parent.id, spare.id)), "HAS_DEPENDENCIES");
    assert.equal(code(await change(child.id, parent.id)), "HAS_DEPENDENCIES");
    await tx.taskDependency.deleteMany({ where: { successorId: parent.id } });
    await tx.milestoneTaskConstraint.deleteMany({ where: { taskId: parent.id } });
    for (const [source, target] of [[child.id, null], [child.id, child.id], [child.id, foreign.id]] as const) {
      assert.equal(code(await change(source, target)), "INVALID", JSON.stringify([source, target]));
    }
    const crmFlag = process.env.CRM_ENABLED;
    process.env.CRM_ENABLED = "true";
    try {
      assert.equal(code(await change(crmTask.id, parent.id)), "INVALID");
    } finally {
      if (crmFlag === undefined) delete process.env.CRM_ENABLED;
      else process.env.CRM_ENABLED = crmFlag;
    }
    assert.ok((await change(child.id, parent.id)).ok);
    const auditCount = () => tx.workloadAudit.count({ where: { entityType: "TASK_STEPS", entityId: parent.id } });
    const attached = await auditCount();
    assert.ok((await change(child.id, parent.id)).ok);
    assert.equal(await auditCount(), attached);
    assert.equal(code(await change(spare.id, child.id)), "INVALID");
    assert.equal(code(await change(parent.id, other.id)), "INVALID");
    assert.equal(code(await saveDependencyStageA(tx, actor, edgeInput)), "INVALID");
    assert.equal(code(await saveMilestoneConstraintTx(tx, actor, constraint)), "INVALID");
    process.env.WORKLOAD_PLANNING_ENABLED = "true";
    assert.equal(code(await validateDependencyProposalTx(tx, { ...actor, role: "ADMIN" }, {
      ...edgeInput, operation: "UPSERT_DEPENDENCY", calendarVersionId: calendar.id, edgeId: null, expectedEdgeVersion: null,
    }, today, "EDIT")), "INVALID");
    assert.ok((await change(spare.id, parent.id)).ok);
    const current = () => tx.task.findMany({ where: { parentTaskId: parent.id }, orderBy: [{ order: "asc" }, { id: "asc" }] });
    const before = await current();
    const reorder = (order: string[]) => reorderSteps(tx, actor, ids.project, parent.id, order);
    assert.equal(code(await reorder([spare.id])), "STALE");
    assert.equal(code(await reorder([spare.id, child.id, other.id])), "STALE");
    assert.equal(code(await reorderSteps(tx, { id: ids.outsider }, ids.project, parent.id, [spare.id, child.id])), "FORBIDDEN");
    assert.deepEqual(await current(), before);
    assert.ok((await reorder([spare.id, child.id])).ok);
    assert.deepEqual((await current()).map(({ id, order, status, planningVersion }) => [id, order, status, planningVersion]),
      [...before].reverse().map(({ id, status, planningVersion }, index) => [id, index + 1, status, planningVersion]));
    const steps = await getTaskSteps(tx, actor, parent.id);
    assert.ok(steps.ok);
    assert.deepEqual(steps.data.subtasks.map(({ taskId }) => taskId), [spare.id, child.id]);
    const timeline = await getProjectTimeline(tx, actor, { projectId: ids.project, from: today, to: today });
    assert.ok(timeline.ok);
    assert.deepEqual(timeline.data.taskSteps.filter(({ parentTaskId }) => parentTaskId === parent.id).map(({ taskId }) => taskId),
      [spare.id, child.id]);
    assert.equal(await tx.timelineAudit.count({ where: { kind: "STEPS_REORDERED", sourceTaskId: parent.id } }), 1);
    assert.ok((await change(child.id, other.id)).ok);
    assert.equal((await tx.task.findUniqueOrThrow({ where: { id: child.id } })).parentTaskId, other.id);
    process.env.WORKLOAD_PLANNING_ENABLED = "false";
    const link = await saveDependencyStageA(tx, actor, { ...edgeInput, predecessorId: child.id, successorId: spare.id });
    assert.ok(link.ok);
    assert.ok((await change(child.id, null)).ok);
    assert.equal(await tx.taskDependency.count({ where: { id: link.data.id, predecessorId: child.id, successorId: spare.id } }), 1);
  }));

test("attach and detach project load without rewriting an already locked period", () =>
  withReviewTransaction(async (tx, ids) => {
    const actor = { id: ids.admin };
    const today = todayVN();
    const from = addDays(today, -4);
    const past = addDays(today, -1);
    const to = addDays(today, 2);
    const group = await tx.taskTimelineGroup.create({
      data: { projectId: ids.project, kind: "PHASE", name: "Target" },
    });
    const [parent, child] = await Promise.all(["A", "B"].map((title) => tx.task.create({ data: {
      id: randomUUID(), projectId: ids.project, creatorId: actor.id, title, assigneeId: ids.lead,
      createdAt: new Date(from), plannedStartOn: new Date(from), plannedEndOn: new Date(to),
      timelineGroupId: title === "A" ? group.id : null,
    } })));
    await recordNewTaskRevisionsTx(tx, [parent, child]);
    const read = async () => {
      const result = await loadCompanyWorkloadInputs(tx, actor, { from, to, asOf: new Date(), programIds: [ids.program] });
      assert.ok(result.ok, JSON.stringify(result));
      return result.taskDays;
    };
    const kept = (rows: Awaited<ReturnType<typeof read>>, day: string) => rows.filter(({ on, planned, taskId }) =>
      on === day && planned && [parent.id, child.id].includes(taskId)).map(({ taskId }) => taskId).sort();
    const attach = (taskId: string, parentTaskId: string | null) => setStepParent(tx, actor, { taskId, parentTaskId });
    const initial = await read();
    const standalone = [parent.id, child.id].sort();
    assert.deepEqual(kept(initial, today), standalone);
    assert.ok((await attach(child.id, parent.id)).ok);
    const during = await read();
    assert.deepEqual(kept(during, past), kept(initial, past));
    assert.deepEqual(kept(during, today), [child.id]);
    const next = await tx.task.findUniqueOrThrow({ where: { id: child.id } });
    assert.equal(next.timelineGroupId, group.id);
    assert.equal(next.assigneeId, ids.lead);
    await tx.task.update({ where: { id: parent.id }, data: { parentDatesMode: "MANUAL" } });
    assert.ok((await attach(child.id, null)).ok);
    const detached = await tx.task.findUniqueOrThrow({ where: { id: child.id } });
    assert.equal(detached.timelineGroupId, group.id);
    assert.equal(detached.assigneeId, ids.lead);
    assert.equal(detached.planningVersion, child.planningVersion);
    const oldParent = await tx.task.findUniqueOrThrow({ where: { id: parent.id } });
    assert.equal(oldParent.shellFrom, null);
    assert.equal(oldParent.parentDatesMode, null);
    assert.deepEqual(kept(await read(), today), standalone);
    const month = today.slice(0, 7);
    assert.ok((await setPeriodLock(tx, actor, { month, requestKey: randomUUID(), reason: "Freeze attach results" })).ok);
    const frozen = await read();
    assert.equal(code(await attach(child.id, parent.id)), "PERIOD_LOCKED");
    assert.ok((await attach(ids.task, parent.id)).ok);
    assert.deepEqual((await read()).filter(({ on }) => on <= endOfMonth(today)),
      frozen.filter(({ on }) => on <= endOfMonth(today)));
  }));

test("detaching a step can move it to another phase of the same project", () =>
  withReviewTransaction(async (tx, ids) => {
    process.env.WORKLOAD_PLANNING_ENABLED = "true";
    const actor = { id: ids.admin };
    const otherProject = await tx.project.create({ data: { id: randomUUID(), ownerId: ids.admin, name: "Other" } });
    const phase = (name: string, projectId = ids.project) => tx.taskTimelineGroup.create({ data: { projectId, kind: "PHASE", name } });
    const from = await phase("From"), to = await phase("To"), foreign = await phase("Foreign", otherProject.id);
    const create = (title: string, parentTaskId: string | null = null) => tx.task.create({ data: {
      id: randomUUID(), projectId: ids.project, creatorId: ids.admin, title, parentTaskId, timelineGroupId: from.id,
    } });
    const parent = await create("Parent");
    const steps = [await create("Keep", parent.id), await create("Move", parent.id), await create("Clear", parent.id)];
    const detach = (taskId: string, groupId?: string | null) => setStepParent(tx, actor, { taskId, parentTaskId: null, groupId });
    assert.equal((await detach(steps[1].id, foreign.id)).ok, false);
    assert.equal((await tx.task.findUniqueOrThrow({ where: { id: steps[1].id } })).parentTaskId, parent.id);
    for (const [step, groupId, expected] of [[steps[0], undefined, from.id], [steps[1], to.id, to.id], [steps[2], null, null]] as const) {
      assert.ok((await detach(step.id, groupId)).ok);
      const saved = await tx.task.findUniqueOrThrow({ where: { id: step.id } });
      assert.equal(saved.parentTaskId, null);
      assert.equal(saved.timelineGroupId, expected);
    }
  }));

test("concurrent dependency creation and adding a step allow only one structure", async () => {
  const db = await createWorkloadTestDb();
  const [userId, projectId, parentId, otherId] = Array.from({ length: 4 }, () => randomUUID());
  const actor = { id: userId };
  const oldEnabled = process.env.WORKLOAD_ENABLED;
  const oldPlanning = process.env.WORKLOAD_PLANNING_ENABLED;
  process.env.WORKLOAD_ENABLED = "true";
  process.env.WORKLOAD_PLANNING_ENABLED = "false";
  try {
    await db.$transaction(async (tx) => {
      await tx.user.create({ data: { id: userId, email: userId + "@test.invalid", name: "wl-54", passwordHash: "unused", role: "ADMIN" } });
      await tx.project.create({ data: { id: projectId, ownerId: userId, name: "wl-54 race" } });
      await tx.task.createMany({ data: [parentId, otherId].map((id) => ({ id, projectId, creatorId: userId, title: id })) });
      await tx.workCalendarVersion.create({ data: {
        projectId, version: 1, effectiveFrom: new Date(todayVN()), publishedAt: new Date(),
        weekdays: [1, 2, 3, 4, 5], exceptions: [],
      } });
    });
    const outcomes = await Promise.all([
      addSubtask(db, actor, { parentTaskId: parentId, title: "Step" }),
      saveDependencyStageA(db, actor, { predecessorId: otherId, successorId: parentId, type: "FS", lagWorkingDays: 0 }),
    ]);
    assert.equal(outcomes.filter(({ ok }) => ok).length, 1, JSON.stringify(outcomes));
    const children = await db.task.count({ where: { parentTaskId: parentId } });
    const dependencies = await db.taskDependency.count({ where: { successorId: parentId } });
    assert.equal(children + dependencies, 1);

    const reorderParent = await db.task.create({
      data: { projectId, creatorId: userId, title: "Reorder parent" },
    });
    const incoming = await db.task.create({
      data: { projectId, creatorId: userId, title: "Incoming" },
    });
    const step = await addSubtask(db, actor, { parentTaskId: reorderParent.id, title: "First" });
    assert.ok(step.ok);
    const attaching = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const attach = db.$transaction(async (tx) => {
      await lockWorkloadSettingsTx(tx);
      attaching.resolve();
      await release.promise;
      return setStepParent(tx, actor, { taskId: incoming.id, parentTaskId: reorderParent.id });
    });
    await attaching.promise;
    const reorder = reorderSteps(db, actor, projectId, reorderParent.id, [step.data.taskId]);
    release.resolve();
    const [attached, stale] = await Promise.all([attach, reorder]);
    assert.ok(attached.ok);
    assert.equal(code(stale), "STALE");
    assert.equal(await db.timelineAudit.count({ where: { projectId, kind: "STEPS_REORDERED" } }), 0);
  } finally {
    await db.$transaction(async (tx) => {
      await tx.workloadAudit.deleteMany({ where: { actorId: userId, entityType: "TASK_STEPS" } });
      await tx.timelineAudit.deleteMany({ where: { projectId, actorId: userId } });
      await tx.taskPlanRevision.deleteMany({ where: { task: { projectId } } });
      await tx.task.deleteMany({ where: { projectId, parentTaskId: { not: null } } });
      await tx.project.deleteMany({ where: { id: projectId } });
      await tx.user.deleteMany({ where: { id: userId } });
    });
    await db.$disconnect();
    if (oldEnabled === undefined) delete process.env.WORKLOAD_ENABLED;
    else process.env.WORKLOAD_ENABLED = oldEnabled;
    if (oldPlanning === undefined) delete process.env.WORKLOAD_PLANNING_ENABLED;
    else process.env.WORKLOAD_PLANNING_ENABLED = oldPlanning;
  }
});

test("an approved future dependency needs review after its predecessor gains a step", () =>
  withWorkloadSupportFixture(async (f) => {
    const rollback = new Error("Rollback wl-54 activation fixture");
    await assert.rejects(f.db.$transaction(async (tx) => {
      const [predecessor, successor] = f.tasks;
      const on = f.effectiveOn;
      const author = { id: f.lead };
      const admin = { id: f.admin };
      const calendar = await tx.workCalendarVersion.create({ data: {
        projectId: f.projectId, effectiveFrom: new Date(on), version: 1, weekdays: [1, 2, 3, 4, 5], exceptions: [],
      } });
      const proposal = await proposeDependencyChange(tx, author, {
        effectiveOn: on, expectedPlanningVersion: successor.planningVersion, requestKey: randomUUID(),
        patch: { operation: "UPSERT_DEPENDENCY", predecessorId: predecessor.id, successorId: successor.id, type: "FS",
          lagWorkingDays: 0, calendarVersionId: calendar.id, edgeId: null, expectedEdgeVersion: null },
      });
      assert.ok(proposal.ok);
      const draft = await createDraft(tx, admin, { requestKey: randomUUID() });
      assert.ok(draft.ok);
      const added = await addProposalToDraft(tx, admin, { draftId: draft.value.id, expectedDraftVersion: draft.value.version,
        proposalId: proposal.value.id, requestKey: randomUUID() });
      assert.ok(added.ok);
      const selection = { draftId: draft.value.id, expectedDraftVersion: added.value.draftVersion, selectedChangeIds: [added.value.id] };
      const preview = await previewDraftSelection(tx, admin, selection);
      assert.ok(preview.ok);
      const receipt = await applySelectedDraft(tx, admin, { ...selection, requestKey: randomUUID(), previewToken: preview.value.hash });
      assert.ok(receipt.ok);
      assert.equal(receipt.value.revisionIds.length, 1);
      assert.ok((await addSubtask(tx, admin, { parentTaskId: predecessor.id, title: "New step" })).ok);
      const result = await activateDueRevisionTx(tx, {
        taskId: successor.id, asOf: new Date(on + "T08:00:00+07:00"), activationKey: randomUUID(),
      });
      assert.deepEqual(result, { status: "NEEDS_REVIEW", revisionId: receipt.value.revisionIds[0], reason: "DEPENDENCY_CHANGED" });
      assert.equal(await tx.taskDependency.count({ where: { predecessorId: predecessor.id, successorId: successor.id } }), 0);
      throw rollback;
    }, { timeout: 25_000 }), (error) => error === rollback);
  }));
