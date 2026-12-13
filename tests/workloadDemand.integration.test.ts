import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { confirmDemandMatch, queryDemandPlan, saveDemandOverride, saveDemandPlan } from "../lib/workload/demandPlans";
import { withReviewTransaction } from "./helpers/workloadReviewFixture";
import { withWorkloadSupportFixture } from "./helpers/workloadSupportFixture";
import { assertWorkloadDatabaseIdentity } from "./helpers/workloadTestDb";

const month = "2032-06";
const on = (date: string) => new Date(date + "T00:00:00Z");

test("real schema, alias dedupe, cross-month sources and 6/2/4 or over-goal demand", () =>
  withReviewTransaction(async (tx, ids) => {
    const admin = { id: ids.admin };
    const teamId = randomUUID();
    const key = { teamId, month, programTypeCode: "EVENT", tier: "A", phase: "DELIVERY" as const };
    const asOf = new Date();
    const names = await tx.$queryRaw<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'
      AND table_name IN ('DemandPlanRow','DemandSourceMatch','DemandLevelOverride') ORDER BY table_name`;
    assert.deepEqual(names.map(({ table_name }) => table_name), ["DemandLevelOverride", "DemandPlanRow", "DemandSourceMatch"]);
    const constraints = await tx.$queryRaw<{ conname: string; kind: string }[]>`
      SELECT c.conname, c.contype::text AS kind FROM pg_constraint c INNER JOIN pg_class t ON t.oid=c.conrelid
      WHERE t.relname IN ('DemandPlanRow','DemandSourceMatch','DemandLevelOverride')`;
    for (const name of ["DemandPlanRow_values_check", "DemandLevelOverride_values_check", "DemandSourceMatch_version_check"]) {
      assert.ok(constraints.some(({ conname, kind }) => conname === name && kind === "c"));
    }
    assert.equal(constraints.filter(({ kind }) => kind === "f").length, 6);
    await tx.salesTeam.create({ data: { id: teamId, name: "WL34 fixture " + teamId } });
    const programIds = Array.from({ length: 8 }, () => randomUUID());
    for (const [i, programId] of programIds.entries()) {
      await tx.workloadProgram.create({ data: { id: programId, canonicalKey: programId, tier: "A", teamId } });
      for (let alias = 0; alias < (i === 0 ? 2 : 1); alias++) {
        const project = await tx.project.create({ data: {
          name: "WL34 fixture source", ownerId: ids.admin, type: "EVENT", status: "ON_PROCESS",
          executionStartAt: on("2032-06-18"), executionEndAt: on(i === 0 ? "2032-07-02" : "2032-06-24"),
        } });
        await tx.sourceBinding.create({ data: { programId, sourceId: project.id, kind: "PROJECT",
          phase: "DELIVERY", layer: "CONFIRMED", effectiveFrom: on("2032-06-01") } });
      }
    }
    const max = await tx.workloadPolicyVersion.aggregate({ _max: { version: true } });
    await tx.workloadPolicyVersion.create({ data: { version: (max._max.version ?? 0) + 1, effectiveFrom: on("2032-06-01"), payload: {
      monthlyPoints: [], actualCapacity: [], calendarVersionIds: [], hoursToPoints: null, staffing: { allowedLevels: ["AE"] }, onboardingTemplates: [],
      demandTemplates: [{ programTypeCode: "EVENT", tier: "A", phase: "DELIVERY", level: "AE", points: 2 }],
    } } });
    const unauthorized = await saveDemandPlan(tx, { id: ids.lead }, { ...key, goalCount: 6, expectedVersion: 0, requestKey: randomUUID() });
    assert.ok(!unauthorized.ok && unauthorized.code === "FORBIDDEN");
    const saved = await saveDemandPlan(tx, admin, { ...key, goalCount: 6, expectedVersion: 0, requestKey: randomUUID() });
    assert.ok(saved.ok);
    const start = await queryDemandPlan(tx, admin, key, asOf);
    assert.ok(start.ok);
    assert.equal(start.value.sourceCount, 8);
    assert.equal(start.value.confirmed, 0);
    assert.equal(start.value.remaining, 6);
    assert.equal(start.value.reconciliation, "UNRECONCILED");
    assert.equal(start.value.levels.find(({ level }) => level === "AE")?.estimate, 12);
    const nextMonth = await queryDemandPlan(tx, admin, { ...key, month: "2032-07" }, asOf);
    assert.ok(nextMonth.ok);
    assert.deepEqual(nextMonth.value.suggestions.map(({ programId }) => programId), [programIds[0]]);

    let version = saved.value.version;
    for (const programId of programIds.slice(0, 2)) {
      const matched = await confirmDemandMatch(tx, admin, { rowId: saved.value.id, expectedVersion: version, programId, requestKey: randomUUID() }, asOf);
      assert.ok(matched.ok);
      version = matched.value.version;
    }
    const candidate = await queryDemandPlan(tx, admin, key, asOf);
    assert.ok(candidate.ok);
    assert.deepEqual([candidate.value.goalCount, candidate.value.confirmed, candidate.value.remaining], [6, 2, 4]);
    assert.equal(candidate.value.levels.find(({ level }) => level === "AE")?.estimate, 8);
    const dup = await confirmDemandMatch(tx, admin, { rowId: saved.value.id, expectedVersion: version, programId: programIds[0], requestKey: randomUUID() }, asOf);
    assert.ok(!dup.ok && dup.code === "STALE");
    const override = await saveDemandOverride(tx, admin, { rowId: saved.value.id, expectedVersion: version, level: "AE", points: 0,
      reason: "Giữ mức 0 của tháng này", requestKey: randomUUID() });
    assert.ok(override.ok);
    version = override.value.version;
    const overridden = await queryDemandPlan(tx, admin, key, asOf);
    assert.ok(overridden.ok);
    assert.equal(overridden.value.levels.find(({ level }) => level === "AE")?.override?.baselinePoints, 2);
    assert.equal(overridden.value.levels.find(({ level }) => level === "AE")?.estimate, 0);

    for (const programId of programIds.slice(2)) {
      const matched = await confirmDemandMatch(tx, admin, { rowId: saved.value.id, expectedVersion: version, programId, requestKey: randomUUID() }, asOf);
      assert.ok(matched.ok);
      version = matched.value.version;
    }
    await saveDemandOverride(tx, admin, { rowId: saved.value.id, expectedVersion: version, level: "AE", points: 9,
      reason: "Giữ lịch sử điều chỉnh", requestKey: randomUUID() }).then((result) => assert.ok(result.ok));
    const over = await queryDemandPlan(tx, admin, key, asOf);
    assert.ok(over.ok);
    assert.equal(over.value.levels.find(({ level }) => level === "AE")?.estimate, 0);
    assert.ok(over.ok);
    assert.deepEqual([over.value.goalCount, over.value.sourceCount, over.value.confirmed, over.value.remaining], [6, 8, 8, 0]);
    assert.equal(over.value.reconciliation, "RECONCILED");
  }));

test("concurrent initial writes serialize to one version; team member cannot cross scope", () =>
  withWorkloadSupportFixture(async (f) => {
    const teamId = randomUUID();
    try {
      await assertWorkloadDatabaseIdentity(f.db);
      await f.db.salesTeam.create({ data: { id: teamId, name: "WL34 CAS " + teamId } });
      const input = { teamId, month, programTypeCode: "EVENT", tier: "A", phase: "DELIVERY" as const, expectedVersion: 0, goalCount: 6 };
      const results = await Promise.all([saveDemandPlan(f.db, { id: f.admin }, { ...input, requestKey: randomUUID() }),
        saveDemandPlan(f.db, { id: f.admin }, { ...input, goalCount: 7, requestKey: randomUUID() })]);
      assert.equal(results.filter(({ ok }) => ok).length, 1);
      assert.ok(results.some((result) => !result.ok && result.code === "STALE"));
      const denied = await saveDemandPlan(f.db, { id: f.lead }, { ...input, expectedVersion: 1, requestKey: randomUUID() });
      assert.ok(!denied.ok && denied.code === "FORBIDDEN");
      assert.equal(await f.db.demandPlanRow.count({ where: { teamId, version: 1 } }), 1);
    } finally {
      await f.db.$transaction(async (tx) => {
        await assertWorkloadDatabaseIdentity(tx);
        const ids = (await tx.demandPlanRow.findMany({ where: { teamId }, select: { id: true } })).map(({ id }) => id);
        await tx.workloadAudit.deleteMany({ where: { actorId: f.admin, entityId: { in: ids }, entityType: "WORKLOAD_DEMAND" } });
        await tx.demandPlanRow.deleteMany({ where: { id: { in: ids }, teamId } });
        await tx.salesTeam.deleteMany({ where: { id: teamId } });
      });
    }
  }));
