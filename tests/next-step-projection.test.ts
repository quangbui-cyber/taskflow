import test from "node:test";
import assert from "node:assert/strict";
import { nextStepProjection, actualCostDecisionPreviews, cashConfirmationPreview, operationConfirmationPreviews, settlementDecisionPreviews } from "../lib/costflow/nextStepProjection";

const steps = [{ role: "MANAGER", assigneeId: "m" }, { role: "ACCOUNTANT", assigneeId: "a" }, { role: "CEO", assigneeId: "c" }];
const request = { kind: "IC", state: "SUBMITTED", creatorId: "owner", currentStep: 0, version: 4, steps };
const people = [{ id: "m", name: "Quản lý A" }, { id: "a", name: "Kế toán B" }, { id: "c", name: "CEO C" }, { id: "owner", name: "Người lập D" }];

test("cash confirmation is available only to assigned actor on signed approved payment; refunds preserve IN direction", () => {
  const paid = { ...request, kind: "REIMBURSEMENT", state: "APPROVED", cashAssigneeId: "cash", signingEvidenceState: "DIGITAL_CONFIRMED", refund: "100" };
  const preview = cashConfirmationPreview(paid, "cash");
  assert.match(preview!.label, /thu tiền hoàn trả/);
  assert.match(preview!.lines.join(" "), /không tự.*đóng tài chính/);
  for (const state of ["DRAFT", "SUBMITTED", "RETURNED", "REJECTED", "WITHDRAWN"]) assert.equal(cashConfirmationPreview({ ...paid, state }, "cash"), undefined);
  assert.equal(cashConfirmationPreview(paid, "other"), undefined);
  assert.equal(cashConfirmationPreview({ ...paid, signingEvidenceState: "CHO_KY" }, "cash"), undefined);
  assert.match(cashConfirmationPreview({ ...paid, refund: "0" }, "cash")!.label, /chi tiền/);
});

test("settlement decisions use only APPROVE/RETURN, name each next actor and never imply cash or financial close", () => {
  const settlement = { ...request, kind: "REIMBURSEMENT" };
  for (let currentStep = 0; currentStep < steps.length; currentStep++) {
    const previews = settlementDecisionPreviews({ ...settlement, currentStep }, steps[currentStep].assigneeId, people);
    assert.equal(previews.REJECT, undefined); assert.equal(previews.WITHDRAW, undefined);
    assert.equal(previews.RETURN?.nextAssigneeId, "owner");
    assert.equal(previews.APPROVE?.nextAssigneeId, steps[currentStep + 1]?.assigneeId ?? null);
    assert.equal(previews.APPROVE?.state, currentStep === 2 ? "APPROVED" : "SUBMITTED");
    assert.match(previews.APPROVE!.lines.join(" "), /không tạo giao dịch tiền.*không tự đóng tài chính/);
  }
  assert.deepEqual(settlementDecisionPreviews(settlement, "unassigned", people), {});
  assert.deepEqual(settlementDecisionPreviews({ ...settlement, state: "RETURNED" }, "m", people), {});
});

test("financial close requests identify project manager and preserve request/decision distinction", () => {
  const previews = operationConfirmationPreviews(17, people[0]);
  for (const command of ["REQUEST_CLOSE_PROJECT", "REQUEST_REOPEN_PROJECT"]) {
    assert.equal(previews[command].nextAssigneeId, "m"); assert.equal(previews[command].version, 17);
    assert.match(previews[command].lines.join(" "), /Quản lý A/);
    assert.match(previews[command].lines.join(" "), /gửi yêu cầu chưa/);
  }
  assert.match(previews.DISCARD_IC_DRAFT.lines.join(" "), /chưa từng gửi.*chưa có hiệu lực/);
  assert.match(previews.ADD_CUSTOMER_CASH_IN.lines.join(" "), /không cấp quyền thanh toán/);
});
test("AC uses the DD sheet engine and fails closed outside its submitted decision capability", () => {
  assert.deepEqual(actualCostDecisionPreviews({ canDecide: false, state: "SUBMITTED", mutationVersion: 5 }), {});
  assert.deepEqual(actualCostDecisionPreviews({ canDecide: true, state: "DRAFT", mutationVersion: 5 }), {});
  const previews = actualCostDecisionPreviews({ canDecide: true, state: "SUBMITTED", mutationVersion: 5 });
  assert.equal(previews.APPROVED?.version, 5);
  assert.match(previews.APPROVED!.lines.join(" "), /không ghi nhận giao dịch tiền/);
  assert.match(previews.RETURNED!.lines.join(" "), /bản sửa.*DD duyệt lại/);
});
test("Manager IC approval names next holder and budget effect; approval never records cash", () => {
  const p = nextStepProjection(request, "m", "APPROVE", people);
  assert.ok(p); assert.equal(p.nextAssigneeId, "a"); assert.equal(p.state, "SUBMITTED");
  assert.match(p.lines.join(" "), /hiệu lực.*Quản lý/); assert.match(p.lines.join(" "), /Kế toán B/);
  assert.match(p.lines.join(" "), /không ghi nhận.*tiền/);
});
for (const action of ["RETURN", "REJECT"] as const) test(`CEO IC ${action} retains budget`, () => {
  const p = nextStepProjection({ ...request, currentStep: 2 }, "c", action, people);
  assert.ok(p); assert.match(p.lines.join(" "), /không tự vô hiệu/);
  assert.equal(p.state, action === "RETURN" ? "RETURNED" : "REJECTED");
});
test("CEO approval is not described as starting IC effect", () => {
  const p = nextStepProjection({ ...request, currentStep: 2 }, "c", "APPROVE", people);
  assert.ok(p); assert.equal(p.label, "Phê duyệt IC"); assert.doesNotMatch(p.lines.join(" "), /bắt đầu có hiệu lực/);
});
for (const kind of ["ADVANCE", "REIMBURSEMENT", "VENDOR_PAYMENT"]) test(`${kind}: final approval and rejection keep cash distinct`, () => {
  const p = nextStepProjection({ ...request, kind, currentStep: 2 }, "c", "APPROVE", people);
  assert.ok(p); assert.match(p.label, /Ký xác nhận nội bộ và duyệt/); assert.match(p.lines.join(" "), /không ghi nhận.*tiền/);
  const rejected = nextStepProjection({ ...request, kind }, "m", "REJECT", people);
  assert.match(rejected!.lines.join(" "), /không cấp quyền thanh toán/);
});
test("Only creator can withdraw SUBMITTED or RETURNED; withdrawal stops IC effect", () => {
  for (const state of ["SUBMITTED", "RETURNED"]) {
    const p = nextStepProjection({ ...request, state }, "owner", "WITHDRAW", people);
    assert.ok(p); assert.equal(p.state, "WITHDRAWN"); assert.match(p.lines.join(" "), /ngừng hiệu lực/);
  }
  assert.equal(nextStepProjection(request, "m", "WITHDRAW", people), null);
  assert.equal(nextStepProjection({ ...request, state: "APPROVED" }, "owner", "WITHDRAW", people), null);
});
test("Unassigned actors and invalid or terminal states have no decision preview", () => {
  assert.equal(nextStepProjection(request, "outsider", "APPROVE", people), null);
  assert.equal(nextStepProjection({ ...request, state: "REJECTED" }, "m", "APPROVE", people), null);
  assert.equal(nextStepProjection({ ...request, steps: [] }, "m", "APPROVE", people), null);
});
test("Preview is bound to request version and never substitutes for mutation validation", () => {
  const p = nextStepProjection(request, "m", "RETURN", people);
  assert.equal(p?.version, 4); assert.equal(p?.nextAssigneeId, "owner");
  assert.match(p!.lines.join(" "), /quyền.*phiên bản.*máy chủ/i);
});
