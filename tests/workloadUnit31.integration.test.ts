import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { queryBalanceProjects } from "../lib/workload/balance";
import { previewBalanceSupport } from "../lib/workload/balancePreview";
import { linkScopeTasks, saveScope } from "../lib/workload/scopes";
import { planSupportDecision } from "../lib/workload/supportDecisions";
import { balanceMonth, withWorkloadBalanceFixture } from "./helpers/workloadBalanceFixture";

test("empty scope is open work, and stale or forbidden support has no write", async () => {
  await withWorkloadBalanceFixture(async (f) => {
    const actor = { id: f.admin };
    const saved = await saveScope(f.db, actor, { programId: f.programId, expectedProgramVersion: f.decision.expectedProgramVersion,
      scopeId: null, expectedVersion: 0, title: "Mảng chưa có việc", requestKey: randomUUID() });
    assert.ok(saved.ok);

    const request = { ...f.decision, expectedProgramVersion: saved.value.programVersion };
    const before = await f.db.workloadAudit.count({ where: { entityId: f.programId } });
    const invalidActor = { id: f.reviewer };
    const unauthorized = await previewBalanceSupport(f.db, invalidActor, request, balanceMonth, new Date());
    assert.ok(!unauthorized.ok);
    assert.equal(unauthorized.code, "FORBIDDEN");
    const direct = await planSupportDecision(f.db, invalidActor, request);
    assert.ok(!direct.ok);
    assert.equal(direct.code, "FORBIDDEN");
    const stale = await planSupportDecision(f.db, actor, f.decision);
    assert.ok(!stale.ok);
    assert.equal(stale.code, "STALE");
    const invalidLink = await linkScopeTasks(f.db, actor, { programId: f.programId, expectedProgramVersion: saved.value.programVersion,
      scopeId: saved.value.id, expectedVersion: saved.value.version, taskIds: [randomUUID()], requestKey: randomUUID() });
    assert.ok(!invalidLink.ok);
    assert.equal(invalidLink.code, "FORBIDDEN");
    assert.equal(await f.db.workloadAudit.count({ where: { entityId: f.programId } }), before);
    assert.equal(await f.db.supportDecision.count({ where: { programId: f.programId } }), 0);

    const data = await queryBalanceProjects(f.db, invalidActor, { month: balanceMonth, asOf: new Date(), team: f.teamId });
    assert.ok(data.ok);
    const row = data.value.rows.find(({ id }) => id === f.programId);
    assert.ok(row);
    assert.equal(row.href, null);
    assert.equal(row.canAssign, false);
    assert.equal(row.scopes.find(({ id }) => id === saved.value.id)?.state, "UNLINKED");
    assert.equal(row.scopes.find(({ id }) => id === saved.value.id)?.taskCount, 0);
  });
});
