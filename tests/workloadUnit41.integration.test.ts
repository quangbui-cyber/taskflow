import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { closeOpportunity } from "../lib/crm/opportunityWorkflow";
import { applyDueHandovers } from "../lib/workload/handoverWorker";
import { addDays, todayVN } from "../lib/workload/timelineDates";
import { assertWorkloadGateReport, requiredWorkloadFiles, workloadFlowOracles } from "../scripts/workload/verify.mjs";
import { withWorkloadCrmFixture } from "./helpers/workloadCrmFixture";
import { assertWorkloadDatabaseIdentity, WORKLOAD_TEST_DATABASE } from "./helpers/workloadTestDb";

test("the final evidence contract rejects missing W-61/W-62, a skip and changed nonfixture contents", () => {
  const files = requiredWorkloadFiles("full");
  const before = "a".repeat(64);
  const report = {
    scope: "full" as const, status: "passed", database: WORKLOAD_TEST_DATABASE, requiredFiles: files,
    results: files.map((file) => ({ file, tests: 1, skipped: 0 })), failures: [], tests: files.length,
    skipped: 0, oracles: workloadFlowOracles, fingerprint: { tables: 136, before, after: before, drift: [] },
  };
  assert.doesNotThrow(() => assertWorkloadGateReport("full", report));
  for (const unit of [42, 43, 44, 45]) {
    const requiredFiles = files.filter((file) => !file.endsWith("workloadUnit" + unit + ".integration.test.ts"));
    assert.throws(() => assertWorkloadGateReport("full", { ...report, requiredFiles }));
  }
  assert.throws(() => assertWorkloadGateReport("full", { ...report, skipped: 1 }));
  assert.throws(() => assertWorkloadGateReport("full", { ...report, fingerprint: { ...report.fingerprint, drift: ["Task"] } }));
  assert.throws(() => assertWorkloadGateReport("full", { ...report, fingerprint: { ...report.fingerprint, after: "b".repeat(64) } }));
});

test("native CRM Close keeps confirmed delivery and historical bidding, invalidates its queued handover, and writes one lineage audit", () =>
  withWorkloadCrmFixture(async (f) => {
    const start = new Date(addDays(todayVN(), -5));
    const { bid, confirmed, task, intent, reason } = await f.db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      const reason = await tx.crmReason.findFirstOrThrow({ where: { group: "CANCELLED", active: true } });
      const project = await tx.project.create({ data: { name: f.prefix + " Current delivery", ownerId: f.admin.id,
        status: "ON_PROCESS", clientId: f.client.id, revenue: 1200 } });
      await tx.workloadProgram.create({ data: { id: f.programId, canonicalKey: f.programId, teamId: f.team.id } });
      const bid = await tx.sourceBinding.create({ data: { programId: f.programId,
        kind: "OPPORTUNITY", sourceId: f.opportunity.id, effectiveFrom: start, phase: "BIDDING", layer: "BIDDING" } });
      const confirmed = await tx.sourceBinding.create({ data: { programId: f.programId,
        kind: "PROJECT", sourceId: project.id, effectiveFrom: start, phase: "DELIVERY", layer: "CONFIRMED" } });
      const task = await tx.task.create({ data: { opportunityId: f.opportunity.id, creatorId: f.admin.id,
        assigneeId: f.pic.id, status: "IN_PROGRESS", title: f.prefix + " Closing work" } });
      const intent = await tx.handoverIntent.create({ data: { taskId: task.id, liveTaskId: task.id,
        fromUserId: f.pic.id, toUserId: f.assignee.id, expectedOwner: { kind: "OPPORTUNITY", id: f.opportunity.id },
        expectedAssigneeId: f.pic.id, approvedBy: f.admin.id, expectedUpdatedAt: task.updatedAt,
        effectiveOn: new Date(addDays(todayVN(), 2)), idempotencyKey: randomUUID() } });
      return { bid, confirmed, task, intent, reason };
    });
    const actor = { id: f.admin.id, name: f.admin.name, role: f.admin.role, accountId: null, managedTeamIds: [], isDataSteward: false };
    const input = { opportunityId: f.opportunity.id, expectedVersion: f.opportunity.version, outcome: "CUSTOMER_CANCELLED",
      reasonId: reason.id, note: "Isolated fixture" };
    const stale = await closeOpportunity(f.db, actor, { ...input, expectedVersion: input.expectedVersion + 1 });
    assert.ok("error" in stale);
    assert.deepEqual(await f.db.sourceBinding.findUniqueOrThrow({ where: { id: bid.id } }), bid);
    assert.deepEqual(await f.db.task.findUniqueOrThrow({ where: { id: task.id } }), task);
    const closed = await closeOpportunity(f.db, actor, input);
    assert.ok("ok" in closed);
    assert.equal(closed.cancelledTasks, 1);
    const opportunity = await f.db.opportunity.findUniqueOrThrow({ where: { id: f.opportunity.id } });
    assert.ok(opportunity.closedAt);
    assert.equal((await f.db.sourceBinding.findUniqueOrThrow({ where: { id: bid.id } })).effectiveTo?.toISOString().slice(0, 10),
      addDays(todayVN(opportunity.closedAt), -1));
    assert.deepEqual(await f.db.sourceBinding.findUniqueOrThrow({ where: { id: confirmed.id } }), confirmed);
    assert.equal((await f.db.project.findUniqueOrThrow({ where: { id: confirmed.sourceId } })).revenue, 1200);
    assert.equal((await f.db.handoverIntent.findUniqueOrThrow({ where: { id: intent.id } })).status, "NEEDS_REVIEW");
    const saved = await f.db.task.findUniqueOrThrow({ where: { id: task.id } });
    assert.equal(saved.assigneeId, f.pic.id);
    assert.equal(saved.status, "CANCELLED");
    assert.equal((await applyDueHandovers(f.db, { now: new Date(addDays(todayVN(), 4) + "T00:00:00+07:00") })).applied, 0);
    assert.deepEqual(await f.db.task.findUniqueOrThrow({ where: { id: task.id } }), saved);
    assert.ok("error" in await closeOpportunity(f.db, actor, input));
    assert.equal(await f.db.workloadAudit.count({ where: { entityId: f.programId, kind: "CRM_LINEAGE_CLOSE" } }), 1);
  }));
