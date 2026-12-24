import assert from "node:assert/strict";
import test from "node:test";
import { checkStepOrder, structureBlockers } from "../lib/workload/stepHierarchy";

test("reorder requires exactly the unique current step IDs", () => {
  assert.deepEqual(checkStepOrder(["a", "b"], ["b", "a"]), { ok: true });
  assert.deepEqual(checkStepOrder([], []), { ok: true });
  for (const order of [["a"], ["a", "b", "c"], ["a", "c"], ["a", "a"]]) {
    assert.deepEqual(checkStepOrder(["a", "b"], order), {
      ok: false, code: "STALE", message: "Danh sách bước đã đổi, tải lại",
    });
  }
});

test("names blockers on both sides and deduplicates milestone labels", () => {
  const inbound = { predecessorId: "a", successorId: "b" };
  const outbound = { predecessorId: "b", successorId: "c" };
  const milestone = { milestoneId: "m" };
  assert.deepEqual(structureBlockers([inbound, outbound, inbound], [milestone, milestone],
    (id) => id.toUpperCase(), () => "X"), ["Phụ thuộc A → B", "Phụ thuộc B → C", "Mốc X"]);
});
