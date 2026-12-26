import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { moveOpportunityWorkToProjectTx } from "../lib/crm/opportunityWin";
import { hasOpenExternalAssignment, resolveExecutionPartyAt } from "../lib/workload/taskExecutionParty";
import { mutateTaskWithReview } from "../lib/workload/taskReview";
import { addDays, todayVN } from "../lib/workload/timelineDates";
import { withReviewTransaction } from "./helpers/workloadReviewFixture";

test("external tasks keep an authorized active assignee, prohibit direct party edits, and audit reassignment", () =>
  withReviewTransaction(async (tx, ids) => {
    const base = await tx.task.findUniqueOrThrow({ where: { id: ids.task } });
    assert.equal(base.executionParty, "COMPANY");
    assert.equal(base.externalPartyName, null);
    const live = await tx.task.update({ where: { id: base.id }, data: {
      status: "IN_PROGRESS", executionParty: "CLIENT", externalPartyName: "Fixture Client", assigneeId: ids.lead,
    } });
    const update = { taskId: live.id, expectedUpdatedAt: live.updatedAt.toISOString(), data: {} };
    assert.equal((await mutateTaskWithReview(tx, { id: ids.admin }, { ...update, executionParty: "SUPPLIER" })).ok, false);
    assert.equal((await mutateTaskWithReview(tx, { id: ids.admin }, { ...update, data: { assigneeId: null } })).ok, false);
    assert.equal((await mutateTaskWithReview(tx, { id: ids.admin }, { ...update, data: { assigneeId: ids.outsider } })).ok, false);
    const spoof = { id: ids.outsider, role: "ADMIN" };
    assert.equal((await mutateTaskWithReview(tx, spoof, { ...update, data: { assigneeId: ids.lead } })).ok, false);
    await tx.projectMember.create({ data: { projectId: ids.project, userId: ids.admin } });
    assert.equal(await hasOpenExternalAssignment(tx, ids.lead, ids.project), true);
    await tx.user.update({ where: { id: ids.admin }, data: { isActive: false } });
    assert.equal((await mutateTaskWithReview(tx, { id: ids.lead }, { ...update, data: { assigneeId: ids.admin } })).ok, false);
    await tx.user.update({ where: { id: ids.admin }, data: { isActive: true } });
    const assigned = await mutateTaskWithReview(tx, { id: ids.lead }, { ...update, data: { assigneeId: ids.admin } });
    assert.ok(assigned.ok);
    assert.equal(assigned.current.assigneeId, ids.admin);
    assert.equal(assigned.current.executionParty, "CLIENT");
    assert.equal(assigned.current.externalPartyName, "Fixture Client");
    assert.equal((await mutateTaskWithReview(tx, { id: ids.lead }, { ...update, status: "DONE" })).ok, false);
    assert.equal(await tx.workloadAudit.count({ where: { entityId: live.id, kind: "EXTERNAL_TASK_ASSIGNEE_CHANGED", actorId: ids.lead } }), 1);
    assert.equal(await hasOpenExternalAssignment(tx, ids.lead, ids.project), false);
    assert.equal(await hasOpenExternalAssignment(tx, ids.admin, ids.project), true);
    assert.deepEqual(await resolveExecutionPartyAt(tx, live.id, todayVN()), { executionParty: "COMPANY", externalPartyName: null });

    const [current] = await tx.taskPlanRevision.findMany({ where: { taskId: live.id, status: "APPLIED", validTo: null } });
    const effective = addDays(todayVN(), 6);
    await tx.taskPlanRevision.update({ where: { id: current.id }, data: { validTo: new Date(addDays(effective, -1)) } });
    await tx.taskPlanRevision.create({ data: {
      taskId: live.id, liveTaskId: live.id, proposedFrom: new Date(effective), validFrom: new Date(effective),
      executionParty: "CLIENT", externalPartyName: "Fixture Client", status: "APPLIED", provenance: "PROPOSAL",
      basePlanningVersion: 0, baseRelevantSnapshot: {}, participantsSnapshot: [],
    } });
    assert.deepEqual(await resolveExecutionPartyAt(tx, live.id, addDays(effective, -1)), { executionParty: "COMPANY", externalPartyName: null });
    assert.deepEqual(await resolveExecutionPartyAt(tx, live.id, effective), { executionParty: "CLIENT", externalPartyName: "Fixture Client" });

    await tx.$executeRawUnsafe("SAVEPOINT validate_party_fixture");
    await assert.rejects(tx.task.update({ where: { id: live.id }, data: { assigneeId: null } }), /Task_execution_party_assignee_check/);
    await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT validate_party_fixture");
    await tx.$executeRawUnsafe("RELEASE SAVEPOINT validate_party_fixture");
    const constraints = await tx.$queryRaw<{ name: string }[]>`
      SELECT conname AS name FROM pg_constraint WHERE conname IN (
        'Task_execution_party_assignee_check','Task_external_party_name_check','TaskPlanRevision_external_party_name_check'
      )
    `;
    assert.equal(constraints.length, 3);
  }));

test("CRM source transfer preserves a linked external task and refuses a destination without its current assignee", () =>
  withReviewTransaction(async (tx, ids) => {
    const client = await tx.client.create({ data: { name: "External execution fixture " + randomUUID() } });
    const programType = await tx.programType.create({ data: { code: randomUUID(), label: "Fixture", color: "#000000" } });
    const opportunity = await tx.opportunity.create({ data: {
      name: "Phase 18 external", clientId: client.id, expectedYear: 2026, source: "OTHER",
      demandSignal: "test", programTypeCode: programType.code,
    } });
    const task = await tx.task.create({ data: {
      title: "Source task", opportunityId: opportunity.id, creatorId: ids.admin, assigneeId: ids.outsider,
      executionParty: "SUPPLIER", externalPartyName: "Fixture vendor",
    } });
    await assert.rejects(moveOpportunityWorkToProjectTx(tx, opportunity.id, ids.project), /Hãy bàn giao/);
    assert.equal((await tx.task.findUniqueOrThrow({ where: { id: task.id } })).opportunityId, opportunity.id);
    await tx.projectMember.create({ data: { projectId: ids.project, userId: ids.outsider } });
    const moved = await moveOpportunityWorkToProjectTx(tx, opportunity.id, ids.project);
    assert.equal(moved.tasks, 1);
    const target = await tx.task.findUniqueOrThrow({ where: { id: task.id } });
    assert.equal(target.projectId, ids.project);
    assert.equal(target.assigneeId, ids.outsider);
    assert.equal(target.executionParty, "SUPPLIER");
    assert.equal(target.externalPartyName, "Fixture vendor");
    assert.equal(target.opportunityId, null);
  }));
