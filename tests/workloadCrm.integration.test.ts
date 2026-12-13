import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { winOpportunity } from "../lib/crm/opportunityWin";
import { withWorkloadCrmFixture } from "./helpers/workloadCrmFixture";
import { assertWorkloadDatabaseIdentity } from "./helpers/workloadTestDb";

test("native Win retry retains one delivery, historical bidding, task identity and current owner references", () =>
  withWorkloadCrmFixture(async (f) => {
    const date = new Date("2026-12-13T07:00:00Z");
    const first = new Date("2026-11-15T00:00:00Z");
    const [binding, event, task, link, intent, proposal] = await f.db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      await tx.workloadProgram.create({ data: { id: f.programId, canonicalKey: f.programId, teamId: f.team.id, tier: "A" } });
      const event = await tx.expectedEvent.create({ data: { clientId: f.client.id, programTypeCode: "MICE", precision: "MONTH",
        year: 2026, month: 12, source: "OTHER", opportunity: { connect: { id: f.opportunity.id } } } });
      const bidding = await tx.sourceBinding.create({ data: { programId: f.programId, kind: "OPPORTUNITY", layer: "BIDDING",
        sourceId: f.opportunity.id, phase: "BIDDING", effectiveFrom: first } });
      await tx.sourceBinding.create({ data: { programId: f.programId, kind: "EXPECTED_EVENT", layer: "FORECAST",
        sourceId: event.id, phase: "DELIVERY", effectiveFrom: first } });
      const task = await tx.task.create({ data: { title: f.prefix + " Task", opportunityId: f.opportunity.id, creatorId: f.pic.id, assigneeId: f.assignee.id } });
      const from = { kind: "OPPORTUNITY", id: f.opportunity.id } as const;
      const scope = await tx.workloadScope.create({ data: { programId: f.programId, title: "Theo dõi" } });
      const scopeLink = await tx.scopeTask.create({ data: { scopeId: scope.id, taskId: task.id,
        sourceSnapshot: { taskId: task.id, kind: from.kind, sourceId: from.id } } });
      const future = new Date("2026-12-24");
      const handover = await tx.handoverIntent.create({ data: { taskId: task.id, liveTaskId: task.id, fromUserId: f.assignee.id, toUserId: f.pic.id,
        expectedOwner: from, expectedAssigneeId: f.assignee.id, expectedUpdatedAt: task.updatedAt, approvedBy: f.admin.id,
        effectiveOn: future, idempotencyKey: randomUUID() } });
      const pending = await tx.taskPlanProposal.create({ data: { taskId: task.id, liveTaskId: task.id, authorId: f.assignee.id,
        basePlanningVersion: task.planningVersion, baseTaskUpdatedAt: task.updatedAt, baseRelevantSnapshot: { owner: from },
        patch: {}, effectiveOn: future } });
      return [bidding, event, task, scopeLink, handover, pending] as const;
    });

    const actor = { id: f.pic.id, name: f.pic.name, role: f.pic.role, accountId: f.picAccount.id, managedTeamIds: [], isDataSteward: false };
    const input = { opportunityId: f.opportunity.id, expectedVersion: 0, contractValue: 123_000_000, wonAt: date, projectName: f.prefix + " Delivery" };
    const results = await Promise.all([winOpportunity(f.db, actor, input), winOpportunity(f.db, actor, input)]);
    const a = results[0], b = results[1];
    assert.ok("ok" in a && "ok" in b);
    assert.deepEqual([a.alreadyWon, b.alreadyWon].sort(), [false, true]);
    assert.equal(a.projectId, b.projectId);
    const bindings = await f.db.sourceBinding.findMany({ where: { programId: f.programId } });
    assert.deepEqual(bindings.filter(({ phase, layer }) => phase === "DELIVERY" && layer === "CONFIRMED").map(({ sourceId }) => sourceId), [a.projectId]);
    assert.equal(bindings.find(({ id }) => id === binding.id)?.effectiveTo?.toISOString().slice(0, 10), "2026-12-12");
    assert.equal(bindings.find(({ sourceId }) => sourceId === event.id)?.effectiveTo?.toISOString().slice(0, 10), "2026-12-12");
    const moved = await f.db.task.findUniqueOrThrow({ where: { id: task.id } });
    assert.equal(moved.projectId, a.projectId);
    assert.equal(moved.opportunityId, null);
    assert.equal(moved.assigneeId, f.assignee.id);
    assert.deepEqual((await f.db.scopeTask.findUniqueOrThrow({ where: { id: link.id } })).sourceSnapshot,
      { taskId: task.id, kind: "PROJECT", sourceId: a.projectId });
    assert.equal((await f.db.handoverIntent.findUniqueOrThrow({ where: { id: intent.id } })).status, "NEEDS_REVIEW");
    assert.equal((await f.db.taskPlanProposal.findUniqueOrThrow({ where: { id: proposal.id } })).status, "CONFLICT");
    assert.equal((await f.db.project.findUniqueOrThrow({ where: { id: a.projectId } })).revenue, input.contractValue);
    assert.equal(await f.db.workloadAudit.count({ where: { kind: "CRM_LINEAGE_WIN", entityId: f.programId } }), 1);
  }));
