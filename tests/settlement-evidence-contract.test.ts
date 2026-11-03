import assert from "node:assert/strict";
import test from "node:test";
import { SETTLEMENT_UPLOAD_EVIDENCE_KINDS, isProjectSettlementRequest, settlementEvidenceRequirements, settlementSubmitBlockers } from "../lib/costflow/projectSettlement";

test("every offered settlement upload kind satisfies an existing requirement", () => {
  for (const [kind] of SETTLEMENT_UPLOAD_EVIDENCE_KINDS) assert.ok(settlementEvidenceRequirements(kind).length > 0, kind);
  assert.deepEqual(settlementEvidenceRequirements("VAT_INVOICE"), ["EXPENSE_EVIDENCE"]);
  assert.deepEqual(settlementEvidenceRequirements("CASH_RECEIPT"), ["DISBURSEMENT_PROOF"]);
  assert.deepEqual(settlementEvidenceRequirements("RELATED_IC_AC"), ["RELATED_IC_AC"]);
  for (const kind of ["EXPENSE_EVIDENCE", "DISBURSEMENT_PROOF", "UNKNOWN", ""]) assert.deepEqual(settlementEvidenceRequirements(kind), []);
});

test("normalized settlement identity and diagnostics remain distinct from legacy dossiers and missing data", () => {
  const payload = { settlement: { dossierVersionId: "version-a", submitBlockers: [{ code: "MISSING_EXPENSE_EVIDENCE", recipientKey: "USER:one" }] } };
  assert.equal(isProjectSettlementRequest("SETTLEMENT", payload), true);
  assert.equal(isProjectSettlementRequest("ADVANCE", payload), false);
  assert.equal(isProjectSettlementRequest("SETTLEMENT", { actualGross: "100" }), false);
  assert.equal(settlementSubmitBlockers({}), null);
  assert.deepEqual(settlementSubmitBlockers(payload), payload.settlement.submitBlockers);
  assert.deepEqual(settlementSubmitBlockers({ settlement: { dossierVersionId: "version-a", submitBlockers: [] } }), []);
});
