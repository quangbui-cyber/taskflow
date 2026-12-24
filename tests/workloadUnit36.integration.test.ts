import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { queryLevelDemand } from "../lib/workload/levels";
import { saveDemandPlan } from "../lib/workload/demandPlans";
import { queryResourceScenarios, saveResourceScenario } from "../lib/workload/resourceScenarios";
import { withReviewTransaction } from "./helpers/workloadReviewFixture";

test("AD title is read-only without grants; scenario storage is separate from actual level supply", () =>
  withReviewTransaction(async (tx, ids) => {
    const admin = { id: ids.admin };
    const member = { id: ids.lead };
    const teamId = randomUUID();
    const month = "2032-06";
    await tx.salesTeam.create({ data: { id: teamId, name: "WL36 " + teamId } });
    await tx.account.create({ data: { userId: member.id, name: "WL36 AD", teamId } });
    await tx.workloadStaffLevelHistory.create({ data: { userId: member.id, level: "AD", startsOn: new Date("2032-06-01") } });
    const key = { team: teamId, monthFrom: month, monthTo: month };
    const stage = await queryLevelDemand(tx, member, key);
    assert.ok(stage.ok);
    assert.equal(stage.value.canManage, false);
    assert.equal(stage.value.canRealize, false);
    assert.equal(stage.value.months[0].levels.find(({ level }) => level === "AD")?.gap, null);
    assert.equal(stage.value.people.length, 0);
    const deniedPlan = await saveDemandPlan(tx, member, { teamId, month, programTypeCode: "EVENT", tier: "A", phase: "DELIVERY",
      goalCount: 6, expectedVersion: 0, requestKey: randomUUID() });
    assert.ok(!deniedPlan.ok && deniedPlan.code === "FORBIDDEN");
    const deniedScenario = await saveResourceScenario(tx, member, { teamId, name: "Ngoài quyền", scenarioId: null,
      expectedVersion: 0, requestKey: randomUUID() });
    assert.ok(!deniedScenario.ok && deniedScenario.code === "FORBIDDEN");
    const before = await queryLevelDemand(tx, admin, key);
    assert.ok(before.ok);
    const saved = await saveResourceScenario(tx, admin, { teamId, name: "Dự kiến riêng", scenarioId: null, expectedVersion: 0, requestKey: randomUUID() });
    assert.ok(saved.ok);
    const scenarios = await queryResourceScenarios(tx, admin, teamId);
    const after = await queryLevelDemand(tx, admin, key);
    assert.ok(scenarios.ok && after.ok);
    assert.deepEqual(after.value.months, before.value.months);
    assert.equal(scenarios.value.scenarios[0].id, saved.value.id);
  }));
