import test from "node:test";
import assert from "node:assert/strict";
import { assertReturnedPaymentSource, assertSameActualReferences, assertRetainedAdvanceSelection, paymentResubmissionSources, assertFreshSupplierVersions } from "../lib/costflow/paymentResubmission";
const ref = { stableLineId: "ac1", versionId: "v1", approvalEventId: "approval1", approvalAttemptId: "attempt1" };

test("supplier edits after signing cannot silently rebind the bank or supplier version at submission", () => {
  const current = { frozenSupplierVersionId: "supplier-v1", frozenBankVersionId: "bank-v1" };
  assert.doesNotThrow(() => assertFreshSupplierVersions(current, { supplierVersionId: "supplier-v1", bankVersionId: "bank-v1" }));
  for (const expected of [{ supplierVersionId: "supplier-v0", bankVersionId: "bank-v1" }, { supplierVersionId: "supplier-v1", bankVersionId: "bank-v0" }, { supplierVersionId: "", bankVersionId: "" }]) assert.throws(() => assertFreshSupplierVersions(current, expected), /ký lại/);
});
test("returned dossier preserves exact AC tuples and rejects silent version/approval replacement", () => {
  const refs = paymentResubmissionSources([{ sourceSnapshot: { approvedActualRefs: [ref] }, amount: "100", icRevisionId: "old-ic", recipientKey: "USER:one" }]);
  assert.deepEqual(refs, [ref]);
  assert.doesNotThrow(() => assertSameActualReferences(refs, [ref]));
  for (const field of Object.keys(ref)) assert.throws(() => assertSameActualReferences(refs, [{ ...ref, [field]: "new" }]));
  assert.throws(() => paymentResubmissionSources([{ sourceSnapshot: { approvedActualRefs: [{}] }, amount: "100", icRevisionId: "ic", recipientKey: "USER:a" }]));
});
test("returned source binds creator, project, kind, state and mutation version", () => {
  const source = { projectId: "p", creatorId: "a", kind: "REIMBURSEMENT", state: "RETURNED", version: 4 };
  const input = { projectId: "p", actorId: "a", kind: "REIMBURSEMENT", version: 4 };
  assert.doesNotThrow(() => assertReturnedPaymentSource(source, input));
  for (const patch of [{ projectId: "foreign" }, { actorId: "outsider" }, { kind: "ADVANCE" }, { version: 3 }]) assert.throws(() => assertReturnedPaymentSource(source, { ...input, ...patch }));
  assert.throws(() => assertReturnedPaymentSource({ ...source, state: "APPROVED" }, input));
});
test("retained advance allocation never changes amount or doubles a reservation", () => {
  const sources = [{ advanceRequestId: "advance1", advanceLineId: "line1", selectedAmount: "100" }];
  assert.doesNotThrow(() => assertRetainedAdvanceSelection(sources, sources));
  assert.throws(() => assertRetainedAdvanceSelection(sources, [{ advanceLineId: "line1", selectedAmount: "101" }]));
  assert.throws(() => assertRetainedAdvanceSelection(sources, []));
  assert.throws(() => assertRetainedAdvanceSelection(sources, [...sources, ...sources]));
});
