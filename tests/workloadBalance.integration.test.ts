import assert from "node:assert/strict";
import { test } from "node:test";
import { queryBalanceProjects } from "../lib/workload/balance";
import { previewBalanceSupport } from "../lib/workload/balancePreview";
import { planSupportDecision } from "../lib/workload/supportDecisions";
import { balanceMonth, withWorkloadBalanceFixture } from "./helpers/workloadBalanceFixture";

const nearly = (actual: number | undefined, expected: number) => assert.ok(actual !== undefined && Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`);
const base = new Date();

test("project-first preserves co-leads, scope dedupe, and other-team load in the balance preview", async () => {
  await withWorkloadBalanceFixture(async (f) => {
    const actor = { id: f.admin };
    const filters = { month: balanceMonth, asOf: base, team: f.teamId };
    const initial = await queryBalanceProjects(f.db, actor, filters);
    assert.ok(initial.ok);
    const row = initial.value.rows.find(({ id }) => id === f.programId);
    assert.ok(row);
    assert.deepEqual(row.people.map(({ userId }) => userId).sort(), [f.lead, f.reviewer].sort());
    assert.deepEqual(row.scopes.map(({ taskCount }) => taskCount).sort(), [1, 2]);
    nearly(row.totals[0].load[0].knownPoints, 10);
    nearly(initial.value.personal.find(({ userId }) => userId === f.lead)?.periods[0].load[0].knownPoints, 10);

    const preview = await previewBalanceSupport(f.db, actor, f.decision, balanceMonth, base);
    assert.ok(preview.ok);
    nearly(preview.value.before.find(({ userId }) => userId === f.lead)?.periods[0].load[0].knownPoints, 10);
    nearly(preview.value.after.find(({ userId }) => userId === f.lead)?.periods[0].load[0].knownPoints, 10);
    nearly(preview.value.after.find(({ userId }) => userId === f.helper)?.periods[0].load[0].knownPoints, 3.5);
    assert.equal(await f.db.supportDecision.count({ where: { programId: f.programId } }), 0);

    const applied = await planSupportDecision(f.db, actor, f.decision);
    assert.ok(applied.ok);
    const later = await queryBalanceProjects(f.db, actor, filters);
    assert.ok(later.ok);
    const updated = later.value.rows.find(({ id }) => id === f.programId);
    assert.ok(updated);
    nearly(updated.totals[0].load[0].knownPoints, 13.5);
    nearly(later.value.personal.find(({ userId }) => userId === f.helper)?.periods[0].load[0].knownPoints, 3.5);
    assert.equal((await f.db.scopeTask.findMany({ where: { taskId: f.tasks[0].id } })).length, 2);
    const keptResponsibility = await f.db.scopeResponsibility.findFirst({ where: { scopeId: f.scope.id, participationId: f.main.id } });
    assert.equal(keptResponsibility?.kind, "COORDINATE");
    const storedTasks = await f.db.task.findMany({ where: { id: { in: f.ids } }, orderBy: { id: "asc" }, select: { id: true, assigneeId: true } });
    assert.ok(storedTasks.every(({ assigneeId }) => assigneeId === f.lead));
  });
});
