import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { queryLevelDemand } from "../lib/workload/levels";
import { saveDemandPlan } from "../lib/workload/demandPlans";
import { assertWorkloadDatabaseIdentity } from "./helpers/workloadTestDb";
import { balanceMonth, from, withWorkloadBalanceFixture } from "./helpers/workloadBalanceFixture";

test("team supply subtracts other teams, mismatched roles keep the actual level and missing stays unknown", () =>
  withWorkloadBalanceFixture(async (f) => {
    const rollback = new Error("rollback levels fixture");
    await assert.rejects(f.db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      await tx.account.create({ data: { name: "WL36 AM", userId: f.lead, teamId: f.teamId } });
      await tx.workloadStaffLevelHistory.createMany({ data: [
        { userId: f.lead, level: "AM", startsOn: new Date(from) },
        { userId: f.reviewer, level: "AE", startsOn: new Date(from) },
      ] });
      await tx.participationSegment.create({ data: { participationId: f.main.id, sizingRole: "LEAD", intensity: "MEDIUM",
        startsOn: new Date("2031-07-01"), endsOn: new Date("2031-07-02") } });
      const plan = await saveDemandPlan(tx, { id: f.admin }, { teamId: f.teamId, month: balanceMonth, programTypeCode: "OTHER",
        tier: "A", phase: "DELIVERY", goalCount: 6, expectedVersion: 0, requestKey: randomUUID() });
      assert.ok(plan.ok);
      const levels = await queryLevelDemand(tx, { id: f.admin }, { monthFrom: balanceMonth, monthTo: "2031-07", team: f.teamId });
      assert.ok(levels.ok);
      assert.deepEqual(levels.value.months.map(({ projectCount }) => projectCount), [1, 1]);
      assert.equal(levels.value.months[0].plan.unmatched, 6);
      assert.equal(levels.value.months[0].plan.matched, 0);
      const june = levels.value.months[0].levels;
      const am = june.find(({ level }) => level === "AM");
      const ae = june.find(({ level }) => level === "AE");
      assert.ok(am && ae);
      assert.ok(Math.abs((am.capacity ?? -1) - 9) < 1e-8);
      assert.ok(Math.abs((ae.capacity ?? -1) - 2) < 1e-8);
      assert.ok(Math.abs(am.demand.CONFIRMED.points - 10) < 1e-8);
      assert.equal(am.mismatches, 1);
      assert.equal(am.gap, null);
      assert.equal(ae.demand.UNMATCHED_PLAN.complete, false);
      assert.equal(levels.value.months[1].levels.find(({ level }) => level === "AM")?.capacity, null);
      throw rollback;
    }, { timeout: 30_000 }), (error) => error === rollback);
  }));
