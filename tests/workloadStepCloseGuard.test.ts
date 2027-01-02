import assert from "node:assert/strict";
import test from "node:test";
import { allStepsDone, openStepsWarning } from "../components/workload/stepCloseGuard";

test("warn only when closing a parent still missing open steps", () => {
  const close = { fromStatus: "IN_PROGRESS", toStatus: "DONE" };
  assert.equal(openStepsWarning({ ...close, done: 0, total: 0 }), null);
  assert.equal(openStepsWarning({ ...close, done: 3, total: 3 }), null);
  assert.equal(openStepsWarning({ ...close, done: 1, total: 3 }), "Còn 2 bước chưa xong. Vẫn đóng việc này?");
  assert.equal(openStepsWarning({ ...close, fromStatus: "DONE", done: 1, total: 3 }), null);
  assert.equal(openStepsWarning({ ...close, toStatus: "TODO", done: 1, total: 3 }), null);
});

test("ask to close the parent only when every live step is done", () => {
  const steps = (...statuses: string[]) => statuses.map((status) => ({ status }));
  assert.equal(allStepsDone([]), false);
  assert.equal(allStepsDone(steps("CANCELLED")), false);
  assert.equal(allStepsDone(steps("DONE", "WAITING_APPROVAL")), false);
  assert.equal(allStepsDone(steps("DONE", "CANCELLED", "DONE")), true);
});
