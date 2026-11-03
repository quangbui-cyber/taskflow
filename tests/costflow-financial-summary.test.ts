import test from "node:test";
import assert from "node:assert/strict";
import { deriveFinancialSummary, type FinancialSummaryInput } from "../lib/costflow/financialSummary";
import { calculateLineCost, calculateMargin, displayMoney, displayNumber, displayPercent } from "../lib/costflow/money";
import { emptyFinance, type IcLine, type Quotation } from "../lib/costflow/types";

test("display uses Vietnamese separators and never fabricates zero-revenue percentages", () => {
  assert.equal(displayMoney("9007199254740993"), "9.007.199.254.740.993 ₫");
  assert.equal(displayNumber("1234.5"), "1.234,5");
  assert.equal(displayPercent("17.79"), "17,79%");
  assert.equal(displayPercent(null), "—");
  assert.equal(calculateMargin({ rawNet: "0/1" }, { rawNet: "100/1" })?.percentDisplay, "—");
});

const cost = (net: string, vatPercent = "0") => calculateLineCost({ quantity: "1", days: "1", unitPrice: net, basis: "NET", vatPercent });
const quote = (net = "1000000"): Quotation => ({
  linePricingSchemaVersion: 2, id: "quote-final", number: 1, parentId: null,
  title: "Finalized sales snapshot", customer: "Test customer", notes: "",
  lines: [{ id: "sell", description: "Service", unit: "Gói", quantity: "1", days: "1", unitPrice: net, basis: "NET", vatPercent: "8", cost: cost(net, "8") }],
  poIds: [], evidenceIds: [], createdBy: "creator", createdAt: "2026-11-03T00:00:00.000Z",
});
const icLine = (price = "600000"): IcLine => ({ id: "buy", description: "Service", unit: "Gói", quantity: "1", days: "1", unitPrice: price, basis: "NET", vatPercent: "8", cost: cost(price, "8") });
const input = (): FinancialSummaryInput => ({ data: emptyFinance(), liquidations: [], cashIns: [], actualCosts: [], actualCostScope: "PROJECT", cash: [] });
const recorded = (value = "400000") => ({ stableLineId: "ac", source: "normalized" as const, cost: cost(value) });
const liquidation = () => ({ id: "tl", version: 1, documentNumber: "TL-test", signedAt: "2026-11-03T00:00:00.000Z", netAmount: "900000", vatAmount: "72000", grossAmount: "972000", evidence: { id: "proof", name: "synthetic.pdf", sha256: "test-hash" }, createdAt: "2026-11-03T00:00:00.000Z" });

test("financial summary: absent sources and absent AC remain distinct from zero", () => {
  const result = deriveFinancialSummary(input());
  assert.equal(result.revenue.state, "CHUA_DU_DU_LIEU");
  assert.equal(result.revenue.value, null);
  assert.equal(result.ic.state, "CHUA_DU_DU_LIEU");
  assert.equal(result.ac.state, "CHUA_GHI_NHAN_AC");
  assert.equal(result.profit.state, "CHUA_DU_DU_LIEU");
  assert.equal(result.profit.percent, null);
  assert.equal(result.receivable.value, null);
});

test("financial summary: a finalized snapshot includes fee totals and is provisional revenue", () => {
  const state = input();
  state.data.quotations = [{ ...quote(), totalLines: [{ id: "fee", label: "Management", kind: "PERCENT", value: "5", vatPercent: "8", references: [{ source: "ITEMS", basis: "NET" }] }] }];
  state.actualCosts = [recorded()];
  const result = deriveFinancialSummary(state);
  assert.equal(result.revenue.value, "1050000");
  assert.equal(result.revenue.source, "FINALIZED_QUOTATION_NET");
  assert.equal(result.revenue.basis, "TRUOC_VAT");
  assert.equal(result.revenue.state, "TAM_TINH");
  assert.equal(result.profit.value, "650000");
  assert.equal(result.profit.state, "TAM_TINH");
});

test("financial summary: unsaved/saved quote drafts never become revenue", () => {
  const state = input();
  state.data.quotationDrafts = [{ id: "draft", version: 1, createdBy: "creator", title: "Draft", clientId: "client", customer: "Test", notes: "", rows: [], globalEvidenceIds: [] }];
  assert.equal(deriveFinancialSummary(state).revenue.value, null);
});

test("financial summary: signed liquidation wins and finalized financial state controls final profit", () => {
  const state = input(); state.data.quotations = [quote()]; state.liquidations = [liquidation()]; state.actualCosts = [recorded()];
  const pending = deriveFinancialSummary(state);
  assert.equal(pending.revenue.value, "900000");
  assert.equal(pending.revenue.source, "SIGNED_LIQUIDATION_NET");
  assert.equal(pending.revenue.state, "OK");
  assert.equal(pending.profit.value, "500000");
  assert.equal(pending.profit.state, "TAM_TINH");
  state.data.closed = true;
  assert.equal(deriveFinancialSummary(state).profit.state, "OK");
});

test("financial summary: zero finalized revenue is present and never fabricates a percentage", () => {
  const state = input(); state.data.quotations = [quote("0")]; state.actualCosts = [recorded("1")];
  const result = deriveFinancialSummary(state);
  assert.equal(result.revenue.value, "0");
  assert.equal(result.profit.value, "-1");
  assert.equal(result.profit.percent, null);
});

test("financial summary: a PO is a before-VAT reference, never a gross receivable target", () => {
  const state = input();
  state.data.pos = [{ id: "po", number: "PO-test", net: "1000000", sourceId: "po-proof" }];
  state.actualCosts = [recorded()];
  const result = deriveFinancialSummary(state);
  assert.equal(result.revenue.value, "1000000");
  assert.equal(result.revenue.source, "CURRENT_PO_NET");
  assert.equal(result.revenue.state, "TAM_TINH");
  assert.equal(result.receivable.state, "CHUA_DU_DU_LIEU");
  assert.equal(result.receivable.value, null);
  assert.deepEqual(result.receivable.reference, { value: "1000000", basis: "TRUOC_VAT", source: "CURRENT_PO_NET" });
});

test("financial summary: an existing zero PO remains a valid provisional source", () => {
  const state = input(); state.data.pos = [{ id: "po", number: "PO-zero", net: "0", sourceId: "proof" }];
  const result = deriveFinancialSummary(state);
  assert.equal(result.revenue.value, "0");
  assert.equal(result.revenue.source, "CURRENT_PO_NET");
});

test("financial summary: Manager-effective IC survives later approval states; draft is never substituted", () => {
  const state = input();
  state.data.revisions = [{ id: "effective", number: 1, effective: true, requestId: "ceo-returned", lines: [icLine()], poIds: [], createdBy: "creator" }, { id: "draft", number: 2, effective: false, requestId: "draft-request", lines: [icLine("999999")], poIds: [], createdBy: "creator" }];
  assert.equal(deriveFinancialSummary(state).ic.value, "600000");
  state.data.revisions[0].effective = false;
  assert.equal(deriveFinancialSummary(state).ic.value, null);
});

test("financial summary: restricted AC may show its scope but never a project profit", () => {
  const state = input(); state.data.quotations = [quote()]; state.actualCosts = [recorded("200000")]; state.actualCostScope = "RESTRICTED";
  const result = deriveFinancialSummary(state);
  assert.equal(result.ac.value, "200000");
  assert.equal(result.ac.scope, "RESTRICTED");
  assert.equal(result.profit.value, null);
  assert.equal(result.profit.state, "KHONG_DU_QUYEN");
  assert.equal(result.profit.scope, "RESTRICTED");
});

test("financial summary: no AC never becomes a 100 percent margin", () => {
  const state = input(); state.data.quotations = [quote()];
  assert.equal(deriveFinancialSummary(state).profit.value, null);
  assert.equal(deriveFinancialSummary(state).profit.percent, null);
});

test("financial summary: invalid AC is surfaced and prevents understated project profit", () => {
  const state = input(); state.data.quotations = [quote()]; state.actualCosts = [recorded(), { stableLineId: "broken", source: "normalized", cost: null }];
  const result = deriveFinancialSummary(state);
  assert.equal(result.ac.state, "CHUA_DU_DU_LIEU");
  assert.equal(result.invalidActualCostCount, 1);
  assert.equal(result.profit.value, null);
});

test("financial summary: normalized cost identity wins over legacy without double counting", () => {
  const state = input(); state.data.quotations = [quote()]; state.actualCosts = [{ ...recorded("999999"), source: "legacy" }, recorded("400000")];
  assert.equal(deriveFinancialSummary(state).ac.value, "400000");
});

test("financial summary: cash remains exact gross actual money and is not incurred AC", () => {
  const state = input(); state.cash = [{ direction: "OUT", amount: "9007199254740993" }, { direction: "IN", amount: "1" }];
  const result = deriveFinancialSummary(state);
  assert.equal(result.cash.netOutGross, "9007199254740992");
  assert.equal(result.cash.basis, "GOM_VAT");
  assert.equal(result.ac.value, null);
});

test("financial summary: customer gross receipts reduce gross AR, independently of incurred costs", () => {
  const state = input(); state.liquidations = [liquidation()];
  state.cashIns = [{ id: "receipt", liquidationId: "tl", milestone: "Final", occurredAt: "2026-11-03T00:00:00.000Z", amount: "100000", reference: "test-receipt", evidence: null, createdAt: "2026-11-03T00:00:00.000Z" }];
  const result = deriveFinancialSummary(state);
  assert.equal(result.receivable.value, "872000");
  assert.equal(result.receivable.basis, "GOM_VAT");
  assert.equal(result.revenue.value, "900000");
  assert.equal(result.profit.value, null);
});

test("financial summary: incomplete IC retains qualified valid subtotal and cannot become an effective card value", () => {
  const state = input();
  state.data.revisions = [{ id: "incomplete", number: 1, effective: true, requestId: "request", lines: [icLine(), { ...icLine(), id: "missing", unitPrice: "", cost: null }], poIds: [], createdBy: "creator" }];
  const result = deriveFinancialSummary(state);
  assert.equal(result.ic.value, null);
  assert.equal(result.budgets.incomplete.amount.net, "600000");
  assert.equal(result.budgets.incomplete.invalidLines, 1);
  assert.equal(result.budgets.incomplete.complete, false);
});
