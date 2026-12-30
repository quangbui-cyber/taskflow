import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import {
  crmAccessFor, crmEnabled, parseCrmAccessUsers, workloadEnabled, workloadPlanningEnabled,
} from "../lib/features";
import { ownerOf, ownerWhere } from "../lib/workOwner";
import {
  WORKLOAD_TEST_DATABASE, withWorkloadUserFixture, workloadFixtureFingerprint,
} from "./helpers/workloadTestDb";

test("Stage B is opt-in behind Workload while CRM access stays independently gated", () => {
  const base = { NODE_ENV: "test" as const };
  assert.equal(workloadEnabled(base), false);
  assert.equal(workloadPlanningEnabled({ ...base, WORKLOAD_PLANNING_ENABLED: "1" }), false);
  assert.equal(workloadPlanningEnabled({ ...base, WORKLOAD_ENABLED: "1" }), false);
  assert.equal(workloadPlanningEnabled({ ...base, WORKLOAD_ENABLED: "true", WORKLOAD_PLANNING_ENABLED: "yes" }), false);
  const stageB = { ...base, WORKLOAD_ENABLED: " TRUE ", WORKLOAD_PLANNING_ENABLED: "1" };
  assert.equal(workloadPlanningEnabled(stageB), true);
  assert.equal(crmEnabled(stageB), false);

  const crm = { ...base, CRM_ENABLED: "1", WORKLOAD_ENABLED: "0", WORKLOAD_PLANNING_ENABLED: "1" };
  const member = { id: "pic", role: "ACCOUNT", isActive: true };
  const allowlist = parseCrmAccessUsers(["pic"]);
  assert.equal(crmEnabled(crm), true);
  assert.deepEqual(allowlist, ["pic"]);
  assert.equal(crmAccessFor(member, { enabled: crmEnabled(crm), accessUserIds: allowlist }), true);
  assert.equal(crmAccessFor(member, { enabled: crmEnabled(crm), accessUserIds: [] }), false);
  assert.equal(crmAccessFor({ ...member, isActive: false }, { enabled: crmEnabled(crm), accessUserIds: allowlist }), false);
  assert.equal(workloadPlanningEnabled(crm), false);
});

test("native Task ownership keeps project and CRM records scoped to their original source", () => {
  const row = { projectId: null, opportunityId: "opp-1", clientId: null };
  assert.deepEqual(ownerWhere(ownerOf(row)), { opportunityId: "opp-1" });
  assert.throws(() => ownerOf({ ...row, projectId: "project-1" }), /đúng một nơi sở hữu/);
});

function fixtureStore(databaseName: string) {
  const unrelated = { id: "keep-this-user", email: "other@test.invalid" };
  const rows = new Map([[unrelated.id, unrelated]]);
  const queries: string[] = [];
  const tx = {
    $queryRaw: async (sql: TemplateStringsArray) => {
      queries.push(sql.join(""));
      return [{ name: databaseName }];
    },
    user: {
      create: async ({ data }: { data: { id: string; email: string } }) => {
        const row = { id: data.id, email: data.email };
        rows.set(row.id, row);
        return row;
      },
      deleteMany: async ({ where }: { where: { id: string; email: string } }) => {
        const row = rows.get(where.id);
        if (row?.email === where.email) rows.delete(where.id);
      },
    },
  };
  const db = { $transaction: (run: (value: typeof tx) => unknown) => run(tx) } as unknown as
    Pick<PrismaClient, "$transaction">;
  return { db, rows, queries };
}

test("a connection that reports the wrong current_database is rejected before fixture writes", async () => {
  const { db, rows, queries } = fixtureStore("taskflow_crm_test");
  const fingerprint = workloadFixtureFingerprint([...rows.values()]);
  await assert.rejects(() => withWorkloadUserFixture(db, async () => assert.fail("fixture callback ran")),
    /not the isolated Workload/);
  assert.equal(workloadFixtureFingerprint([...rows.values()]), fingerprint);
  assert.deepEqual(queries, ["SELECT current_database() AS name"]);
});

test("fixture cleanup rechecks the database and removes only its UUID after failure", async () => {
  const { db, rows, queries } = fixtureStore(WORKLOAD_TEST_DATABASE);
  const fingerprint = workloadFixtureFingerprint([...rows.values()]);
  let fixtureId = "";
  await assert.rejects(() => withWorkloadUserFixture(db, async (user) => {
    fixtureId = user.id;
    assert.match(fixtureId, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    assert.equal(rows.get(fixtureId)?.email, `workload-${fixtureId}@test.invalid`);
    assert.equal(rows.size, 2);
    throw new Error("fixture test failure");
  }), /fixture test failure/);
  assert.ok(fixtureId);
  assert.equal(rows.has(fixtureId), false);
  assert.equal(workloadFixtureFingerprint([...rows.values()]), fingerprint);
  assert.deepEqual(queries, ["SELECT current_database() AS name", "SELECT current_database() AS name"]);
});
