import assert from "node:assert/strict";
import test from "node:test";
import { signatureBindingMatches, signatureContentKey } from "../lib/ui/signatureBinding";
import { directionalCashProgress } from "../lib/costflow/paymentSettlement";

test("refund IN progress consumes IN only and supports zero remaining without reopening cash", () => {
  const input = { kind: "REIMBURSEMENT", refundDue: "2000000", amount: "2000000", paidIn: "2000000", paidOut: "0" };
  assert.deepEqual(directionalCashProgress(input), { direction: "IN", paidAmount: "2000000", remainingAmount: "0", progress: "DA_CHI_DU" });
  assert.equal(directionalCashProgress({ ...input, paidIn: "1000000", paidOut: "2000000" }).remainingAmount, "1000000");
  assert.equal(directionalCashProgress({ ...input, kind: "ADVANCE", paidOut: "500000" }).remainingAmount, "1500000");
  assert.throws(() => directionalCashProgress({ ...input, paidIn: "2000001" }), /đối soát/);
  assert.equal(directionalCashProgress({ ...input, refundDue: "0", amount: "0", paidIn: "0", paidOut: "0" }).remainingAmount, "0");
});

test("all signed payment fields invalidate a captured signature, while secrets and transport do not", () => {
  const form = new FormData();
  const fields = { kind: "ADVANCE", title: "Đề nghị", recipientKey: "USER:a", revisionId: "ic1", amount: "100", lines: "[]", explanation: "Lý do", selectedAdvances: "[]", acLineRefs: "[]", expectedSettlementDate: "2026-11-10", invoiceNumber: "01", evidenceIds: "[]" };
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  const before = signatureContentKey(form);
  for (const [name, value] of Object.entries(fields)) {
    form.set(name, `${value} changed`);
    assert.equal(signatureBindingMatches(before, signatureContentKey(form)), false, name);
    form.set(name, value);
  }
  form.set("signatureData", "test-only"); form.set("signaturePin", "test-only"); form.set("version", "5");
  assert.equal(signatureBindingMatches(before, signatureContentKey(form)), true);
  assert.equal(signatureBindingMatches(null, before), false);
});
