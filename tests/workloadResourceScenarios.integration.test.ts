import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  addScenarioCapacityLine, queryResourceScenarios, readScenarioActualBaseline, realizeScenario,
  requestScenarioRealization, saveResourceScenario, setScenarioCapacityMonth,
} from "../lib/workload/resourceScenarios";
import { setCapacityOverride, setGrant, setStaffLevel } from "../lib/workload/settings";
import { withReviewTransaction } from "./helpers/workloadReviewFixture";

test("scenario schema, 0/null ramp, and selected line/month realization with no double actual", () => withReviewTransaction(async (tx, ids) => {
  const admin = { id: ids.admin };
  const manager = { id: ids.outsider };
  const teamId = randomUUID();
  const tableNames = await tx.$queryRaw<{ table_name: string }[]>`
    SELECT table_name FROM information_schema.tables WHERE table_schema='public'
    AND table_name IN ('ResourceScenario','ScenarioCapacityLine','ScenarioCapacityMonth','ScenarioRealization') ORDER BY table_name`;
  assert.deepEqual(tableNames.map(({ table_name }) => table_name), ["ResourceScenario", "ScenarioCapacityLine", "ScenarioCapacityMonth", "ScenarioRealization"]);
  const foreignKeys = await tx.$queryRaw<{ name: string }[]>`
    SELECT c.conname AS name FROM pg_constraint c INNER JOIN pg_class t ON t.oid=c.conrelid
    WHERE c.contype='f' AND t.relname IN ('ResourceScenario','ScenarioCapacityLine','ScenarioCapacityMonth','ScenarioRealization')`;
  assert.equal(foreignKeys.length, 9);
  await tx.salesTeam.create({ data: { id: teamId, name: "WL35 Team " + teamId } });
  assert.ok((await setGrant(tx, admin, { kind: "TEAM_MANAGER", scopeId: teamId, userId: manager.id,
    granted: true, expectedGranted: false, requestKey: randomUUID() })).ok);
  const version = (await tx.workloadPolicyVersion.aggregate({ _max: { version: true } }))._max.version ?? 0;
  await tx.workloadPolicyVersion.create({ data: { version: version + 1, effectiveFrom: new Date("2032-06-01"), payload: {
    monthlyPoints: [], actualCapacity: [], calendarVersionIds: [], hoursToPoints: null, staffing: { allowedLevels: ["AE"] },
    onboardingTemplates: [
      { templateId: "AE-test", level: "AE", monthOffset: 0, expectedCapacity: 0 },
      { templateId: "AE-test", level: "AE", monthOffset: 1, expectedCapacity: null },
    ],
  } } });
  const userCount = await tx.user.count();
  const capacityCount = await tx.workloadCapacityOverride.count();
  const save = await saveResourceScenario(tx, manager, { scenarioId: null, teamId, name: "Hai mốc làm quen", expectedVersion: 0, requestKey: randomUUID() });
  assert.ok(save.ok);
  const scenarioId = save.value.id;
  const line = await addScenarioCapacityLine(tx, manager, { scenarioId, expectedVersion: save.value.version, requestKey: randomUUID(),
    level: "AE", kind: "HIRE", readyMonth: "2032-06", templateKey: "AE-test", existingUserId: null, assumptions: "Tháng đầu làm quen" });
  assert.ok(line.ok && line.value.lineId);
  const lineId = line.value.lineId;
  const before = await queryResourceScenarios(tx, manager, teamId);
  assert.ok(before.ok && !before.value.canRealize);
  assert.deepEqual(before.value.scenarios[0].lines[0].months.map(({ points }) => points), [0, null]);
  assert.equal(await tx.user.count(), userCount);
  assert.equal(await tx.workloadCapacityOverride.count(), capacityCount);
  assert.equal(await tx.scenarioRealization.count({ where: { lineId } }), 0);

  const override = await setScenarioCapacityMonth(tx, manager, { scenarioId, lineId, expectedVersion: line.value.version, requestKey: randomUUID(),
    month: "2032-06", points: 4, reason: "Có thêm thời gian làm quen" });
  assert.ok(override.ok);
  assert.ok((await setStaffLevel(tx, admin, { userId: ids.lead, effectiveOn: "2032-06-01", expected: null, level: "AE", requestKey: randomUUID() })).ok);
  const input = { scenarioId, lineId, userId: ids.lead, expectedVersion: override.value.version, requestKey: randomUUID(),
    effectiveOn: "2032-06-16", actualCapacity: 8, expectedCapacity: null, reason: "Đã xác nhận người thật ngày 16" };
  const denied = await realizeScenario(tx, manager, input);
  assert.ok(!denied.ok && denied.code === "FORBIDDEN");
  const asked = await requestScenarioRealization(tx, manager, { ...input, requestKey: randomUUID() });
  assert.ok(asked.ok);
  assert.equal(await tx.workloadCapacityOverride.count(), capacityCount);
  const staleScenario = await realizeScenario(tx, admin, input);
  assert.ok(!staleScenario.ok && staleScenario.code === "STALE");
  const current = { ...input, expectedVersion: asked.value.version };
  const confirmed = await realizeScenario(tx, admin, current);
  assert.ok(confirmed.ok);
  const retry = await realizeScenario(tx, admin, current);
  assert.deepEqual(retry, confirmed);
  assert.equal(await tx.workloadCapacityOverride.count(), capacityCount + 1);
  assert.equal(await tx.scenarioRealization.count({ where: { lineId } }), 1);
  const later = await queryResourceScenarios(tx, admin, teamId);
  assert.ok(later.ok);
  const saved = later.value.scenarios[0].lines[0];
  assert.equal(saved.pendingRealization, null);
  assert.equal(saved.months[0].templatePoints, 0);
  assert.equal(saved.months[0].projectedRemaining, 2);
  assert.equal(saved.months[0].realized?.pointsInMonth, 4);
  assert.equal(saved.months[1].projectedRemaining, null);
  assert.equal(saved.months[1].realized, null);
  assert.equal(await tx.user.count(), userCount);
}));

test("actual version CAS, and the same user cannot be realized twice in a month", () => withReviewTransaction(async (tx, ids) => {
  const actor = { id: ids.admin };
  const teamId = randomUUID();
  await tx.salesTeam.create({ data: { id: teamId, name: "WL35 version " + teamId } });
  assert.ok((await setStaffLevel(tx, actor, { userId: ids.lead, effectiveOn: "2032-08-01", expected: null, level: "AE", requestKey: randomUUID() })).ok);
  const persisted = await saveResourceScenario(tx, actor, { scenarioId: null, teamId, name: "So sánh phương án", expectedVersion: 0, requestKey: randomUUID() });
  assert.ok(persisted.ok);
  const scenarioId = persisted.value.id;
  const shared = { scenarioId, level: "AE" as const, readyMonth: "2032-08", kind: "HIRE" as const, existingUserId: null,
    templateKey: null, assumptions: "Chưa xác nhận người" };
  const one = await addScenarioCapacityLine(tx, actor, { ...shared, expectedVersion: persisted.value.version, requestKey: randomUUID() });
  assert.ok(one.ok && one.value.lineId);
  const two = await addScenarioCapacityLine(tx, actor, { ...shared, expectedVersion: one.value.version, requestKey: randomUUID() });
  assert.ok(two.ok && two.value.lineId);
  const set = await setCapacityOverride(tx, actor, { userId: ids.lead, effectiveOn: "2032-08-01", expected: null,
    points: 3, reason: "Công suất nền đã cập nhật", requestKey: randomUUID() });
  assert.ok(set.ok);
  const change = { scenarioId, lineId: one.value.lineId, userId: ids.lead, effectiveOn: "2032-08-15",
    actualCapacity: 6, reason: "Xác nhận tháng", expectedCapacity: null, expectedVersion: two.value.version, requestKey: randomUUID() };
  const stale = await realizeScenario(tx, actor, change);
  assert.ok(!stale.ok && stale.code === "STALE");
  const baseline = await readScenarioActualBaseline(tx, actor, { scenarioId, userId: ids.lead, on: change.effectiveOn });
  assert.ok(baseline.ok && baseline.value);
  const first = await realizeScenario(tx, actor, { ...change, expectedCapacity: { id: baseline.value.id, version: baseline.value.version } });
  assert.ok(first.ok);
  const override = await readScenarioActualBaseline(tx, actor, { scenarioId, userId: ids.lead, on: change.effectiveOn });
  assert.ok(override.ok && override.value);
  const double = await realizeScenario(tx, actor, { ...change, lineId: two.value.lineId, expectedVersion: first.value.version, requestKey: randomUUID(),
    expectedCapacity: { id: override.value.id, version: override.value.version } });
  assert.ok(!double.ok && double.code === "STALE");
  assert.equal(await tx.scenarioRealization.count({ where: { userId: ids.lead } }), 1);
}));
