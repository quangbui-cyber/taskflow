import assert from "node:assert/strict";
import test from "node:test";
import { openStepsWarning } from "../components/workload/stepCloseGuard";

test("warn only when closing a parent still missing open steps", () => {
  const close = { fromStatus: "IN_PROGRESS", toStatus: "DONE" };
  assert.equal(openStepsWarning({ ...close, done: 0, total: 0 }), null);
  assert.equal(openStepsWarning({ ...close, done: 3, total: 3 }), null);
  assert.equal(openStepsWarning({ ...close, done: 1, total: 3 }), "Còn 2 bước chưa xong. Vẫn đóng việc này?");
  assert.equal(openStepsWarning({ ...close, fromStatus: "DONE", done: 1, total: 3 }), null);
  assert.equal(openStepsWarning({ ...close, toStatus: "TODO", done: 1, total: 3 }), null);
});
