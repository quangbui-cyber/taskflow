import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { commitBalanceSupport } from "../lib/workload/balancePreview";
import { queryBalanceHandoverChoices, queryWeeklyReview } from "../lib/workload/balanceWeekly";
import { appendSupportReview, recordSupportSignal } from "../lib/workload/reviews";
import { balanceMonth, withWorkloadBalanceFixture } from "./helpers/workloadBalanceFixture";

test("weekly follow-up keeps the same decision, history, allocation and pending handover", () =>
  withWorkloadBalanceFixture(async (f) => {
    const manager = { id: f.admin };
    const choices = await queryBalanceHandoverChoices(f.db, manager, f.programId, f.scope.id);
    assert.ok(choices.ok);
    assert.equal(choices.value.length, 2);
    const chosen = choices.value.find(({ id }) => id === f.tasks[0].id);
    assert.ok(chosen);
    assert.ok(chosen.assignee?.includes("Minh"));
    const planned = await commitBalanceSupport(f.db, manager, { ...f.decision, handovers: [chosen] }, balanceMonth, new Date());
    assert.ok(planned.ok);
    const decisionId = planned.value.id;
    assert.equal(planned.value.handovers[0].status, "PLANNED");
    const state = () => Promise.all([
      f.db.workloadParticipation.findMany({ where: { programId: f.programId }, include: { segments: { orderBy: { id: "asc" } } }, orderBy: { id: "asc" } }),
      f.db.task.findMany({ where: { id: { in: f.ids } }, orderBy: { id: "asc" } }),
      f.db.handoverIntent.findMany({ where: { taskId: { in: f.ids } }, orderBy: { id: "asc" } }),
    ]);
    const original = await state();
    assert.equal(original[2].length, 1);
    assert.equal(original[2][0].taskId, chosen.id);
    assert.ok(original[1].every(({ assigneeId }) => assigneeId === f.lead));
    const changed = await appendSupportReview(f.db, manager, { decisionId, expectedVersion: planned.value.version,
      kind: "UNCHANGED", idempotencyKey: randomUUID() });
    assert.ok(changed.ok);
    assert.equal(changed.value.note, null);
    assert.equal(changed.value.actorId, f.admin);
    assert.ok(changed.value.reviewedAt instanceof Date);
    assert.deepEqual(await state(), original);
    const nextWeek = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const carried = await queryWeeklyReview(f.db, manager, f.programId, nextWeek);
    assert.ok(carried.ok);
    const row = carried.value.rows.find(({ id }) => id === decisionId);
    assert.ok(row?.open);
    assert.ok(row.comparison?.before && row.comparison.after);
    assert.equal(row.history[0].kind, "UNCHANGED");
    assert.equal(row.handovers[0].status, "PLANNED");

    assert.ok((await recordSupportSignal(f.db, { id: f.lead }, { programId: f.programId, reason: "Cần rà thêm mảng bàn giao" })).ok);
    const closed = await appendSupportReview(f.db, manager, { decisionId, expectedVersion: row.version, kind: "CLOSE", idempotencyKey: randomUUID() });
    assert.ok(closed.ok);
    assert.deepEqual(await state(), original);
    const history = await queryWeeklyReview(f.db, manager, f.programId, nextWeek);
    assert.ok(history.ok);
    assert.deepEqual(history.value.rows.find(({ id }) => id === decisionId)?.history.map(({ kind }) => kind), ["UNCHANGED", "CLOSE"]);
    assert.equal(history.value.rows.find(({ id }) => id === decisionId)?.open, false);
    assert.equal(history.value.signals[0].reason, "Cần rà thêm mảng bàn giao");
  }));
