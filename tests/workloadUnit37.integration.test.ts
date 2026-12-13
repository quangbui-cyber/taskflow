import assert from "node:assert/strict";
import test from "node:test";
import { planLegacyMigration, createApplyBatch, applyLegacyBatch, rollbackLegacyBatch } from "../lib/crm/legacyMigration";
import { querySchedule } from "../lib/workload/queries";
import { toWorkloadSourceSummary } from "../lib/workload/sourceSummary";
import { workloadLineageAvailable } from "../lib/workload/lineage";
import { withWorkloadCrmFixture } from "./helpers/workloadCrmFixture";

test("legacy apply/rollback preserves canonical match and source masking still holds", () =>
  withWorkloadCrmFixture(async (f) => {
    const legacy = await f.db.project.create({ data: { ownerId: f.admin.id, name: f.prefix + " Legacy",
      accountId: f.picAccount.id, clientId: f.client.id, status: "BIDDING", revenue: 1250, type: "MICE" } });
    const task = await f.db.task.create({ data: { title: f.prefix + " Legacy task", projectId: legacy.id, creatorId: f.admin.id } });
    await f.db.workloadProgram.create({ data: { id: f.programId, canonicalKey: f.programId, teamId: f.team.id, tier: "A" } });
    await f.db.sourceBinding.create({ data: { programId: f.programId, sourceId: legacy.id, kind: "PROJECT", phase: "BIDDING",
      layer: "BIDDING", effectiveFrom: new Date("2026-11-01") } });
    const row = await f.db.demandPlanRow.create({ data: { teamId: f.team.id, month: new Date("2026-12-01"), programTypeCode: "MICE",
      tier: "A", phase: "BIDDING", goalCount: 2 } });
    const match = await f.db.demandSourceMatch.create({ data: { rowId: row.id, teamId: row.teamId, workMonth: row.month, phase: row.phase,
      canonicalProgramId: f.programId, confirmedById: f.admin.id } });
    const planner = await planLegacyMigration(f.db, { projectIds: [legacy.id] });
    const operator = { actorName: f.prefix, databaseHost: "127.0.0.1" };
    const preflight = planner.rows[0];
    assert.ok(preflight && ["MIGRATE", "NEEDS_REVIEW"].includes(preflight.classification));
    const batch = await createApplyBatch(f.db, planner, { ...operator, projectIds: [legacy.id],
      approvedReviewIds: preflight.classification === "NEEDS_REVIEW" ? [legacy.id] : [] });
    const applied = await applyLegacyBatch(f.db, batch.batchId);
    assert.equal(applied.applied, 1);
    const moved = await f.db.task.findUniqueOrThrow({ where: { id: task.id } });
    assert.ok(moved.opportunityId);
    assert.equal(await f.db.sourceBinding.count({ where: { programId: f.programId, sourceId: moved.opportunityId, effectiveTo: null } }), 1);
    assert.deepEqual(await f.db.demandSourceMatch.findUniqueOrThrow({ where: { id: match.id } }), match);

    const outcome = await rollbackLegacyBatch(f.db, batch.batchId, operator);
    assert.ok("ok" in outcome);
    assert.equal((await f.db.task.findUniqueOrThrow({ where: { id: task.id } })).projectId, legacy.id);
    assert.equal((await f.db.project.findUniqueOrThrow({ where: { id: legacy.id } })).revenue, 1250);
    assert.equal(await f.db.sourceBinding.count({ where: { programId: f.programId, sourceId: legacy.id, effectiveTo: null } }), 1);
    assert.deepEqual(await f.db.demandSourceMatch.findUniqueOrThrow({ where: { id: match.id } }), match);

    const safe = toWorkloadSourceSummary({ programId: "workload-key", label: f.opportunity.name, clientName: f.client.name,
      teamId: f.team.id, source: { kind: "OPPORTUNITY", opportunityId: f.opportunity.id } }, { canAccessCrm: false, canOpenProject: false });
    assert.equal(safe.href, null);
    assert.equal(safe.sourceId, null);
    for (const secret of [f.opportunity.id, f.opportunity.name, f.client.name]) assert.ok(!JSON.stringify(safe).includes(secret));
    const workFlag = process.env.WORKLOAD_ENABLED;
    const crmFlag = process.env.CRM_ENABLED;
    process.env.WORKLOAD_ENABLED = "false";
    process.env.CRM_ENABLED = "false";
    try {
      assert.equal(await f.db.$transaction(workloadLineageAvailable), false);
      process.env.WORKLOAD_ENABLED = "true";
      const schedule = await querySchedule(f.db, { id: f.outsider.id }, {
        status: "ALL", includeForecast: true, from: "2026-12-01", to: "2026-12-31", asOf: "2026-12-13",
      });
      assert.ok(schedule.ok);
      for (const secret of [f.opportunity.id, f.opportunity.name, f.client.name]) {
        assert.ok(!JSON.stringify(schedule.data).includes(secret));
      }
    } finally {
      if (workFlag === undefined) delete process.env.WORKLOAD_ENABLED; else process.env.WORKLOAD_ENABLED = workFlag;
      if (crmFlag === undefined) delete process.env.CRM_ENABLED; else process.env.CRM_ENABLED = crmFlag;
    }
  }));
