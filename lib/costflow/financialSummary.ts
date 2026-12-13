import { completeIcLines } from "./budgetDraft";
import { currentPurchaseOrders } from "./budgetSources";
import { deriveCustomerAccounting, type CustomerCashInFact, type CustomerLiquidationFact } from "./customerAccounting";
import { decimal, displayMoney, round, sum, totals, type CalculatedCost } from "./money";
import { projectQuotation } from "./quotationProjection";
import type { CashRow, FinanceData, IcRevision } from "./types";

export type FinancialState = "OK" | "TAM_TINH" | "CHUA_DU_DU_LIEU" | "CHUA_GHI_NHAN_AC" | "KHONG_DU_QUYEN";
export type FinancialBasis = "TRUOC_VAT" | "GOM_VAT";
export type FinancialScope = "PROJECT" | "RESTRICTED";
export type FinancialMetric = {
  value: string | null;
  basis: FinancialBasis;
  state: FinancialState;
  source: string;
  sourceLabel: string;
  scope: FinancialScope;
};
export type IcSummary = {
  id: string;
  amount: CalculatedCost;
  complete: boolean;
  validLines: number;
  invalidLines: number;
  totalLines: number;
  suppliers: number;
  assignedLines: number;
  evidenceLines: number;
};
export type FinancialSummaryInput = {
  data: FinanceData;
  liquidations: CustomerLiquidationFact[];
  cashIns: CustomerCashInFact[];
  actualCosts: { stableLineId: string; source: "normalized" | "legacy"; cost: CalculatedCost | null }[];
  actualCostScope: FinancialScope;
  cash: Pick<CashRow, "direction" | "amount">[];
};
export type FinancialSummary = {
  revenue: FinancialMetric;
  ic: FinancialMetric;
  ac: FinancialMetric;
  profit: FinancialMetric & { percent: string | null };
  receivable: FinancialMetric & { targetGross: string | null; reference: { value: string; basis: "TRUOC_VAT"; source: "CURRENT_PO_NET" } | null; collectedGross: string };
  actualCostCount: number;
  invalidActualCostCount: number;
  validActualCostSubtotalNet: string;
  budgets: Record<string, IcSummary>;
  effectiveRevisionId: string | null;
  budgetEstimate: { net: string; percent: string | null } | null;
  cash: { outGross: string | null; refundedGross: string | null; netOutGross: string | null; basis: "GOM_VAT"; scope: "PROJECT"; transactions: number };
};

/** Quotation is the immutable finalized collection; quotationDrafts is never eligible. */
export function finalizedQuotationSource(data: FinanceData) {
  const quotation = data.quotations?.at(-1);
  if (!quotation) return null;
  try {
    const projection = projectQuotation(quotation);
    return projection.incomplete ? null : { quotation, projection };
  } catch {
    return null;
  }
}

export function summarizeIcRevision(revision: Pick<IcRevision, "id" | "lines">): IcSummary {
  const costs: CalculatedCost[] = [];
  for (const line of revision.lines) {
    try { costs.push(completeIcLines([line])[0].cost); } catch { /* Incomplete drafts retain a qualified valid subtotal. */ }
  }
  return {
    id: revision.id, amount: totals(costs),
    complete: revision.lines.length > 0 && costs.length === revision.lines.length,
    validLines: costs.length, invalidLines: revision.lines.length - costs.length, totalLines: revision.lines.length,
    suppliers: new Set(revision.lines.flatMap(line => line.vendorId ? [line.vendorId] : [])).size,
    assignedLines: revision.lines.filter(line => !!line.vendorId).length,
    evidenceLines: revision.lines.filter(line => !!line.evidenceIds?.length || !!line.evidenceReason?.trim()).length,
  };
}

const metric = (value: string | null, state: FinancialState, source: string, sourceLabel: string, basis: FinancialBasis = "TRUOC_VAT", scope: FinancialScope = "PROJECT"): FinancialMetric => ({ value, state, source, sourceLabel, basis, scope });

/** Display projection only. Approval, cash and close commands keep their owning authority. */
export function deriveFinancialSummary(input: FinancialSummaryInput): FinancialSummary & { accounting: ReturnType<typeof deriveCustomerAccounting> } {
  const quotation = finalizedQuotationSource(input.data);
  const pos = currentPurchaseOrders(input.data.pos);
  const poNet = round(sum(pos.map(po => decimal(po.net))));
  // Normalize by stable identity before assessing completeness too: an invalid
  // normalized successor cannot silently fall back to an obsolete legacy cost.
  const facts = new Map<string, FinancialSummaryInput["actualCosts"][number]>();
  for (const row of input.actualCosts.filter(row => row.source === "legacy")) facts.set(row.stableLineId, row);
  for (const row of input.actualCosts.filter(row => row.source === "normalized")) facts.set(row.stableLineId, row);
  const actuals = [...facts.values()];
  const validActuals = actuals.flatMap(row => row.cost ? [{ ...row, cost: row.cost }] : []);
  const invalidCount = actuals.length - validActuals.length;
  const accounting = deriveCustomerAccounting({
    liquidations: input.liquidations, cashIns: input.cashIns,
    quotation: quotation ? { net: quotation.projection.amount.net, gross: quotation.projection.amount.gross } : null,
    purchaseOrderNet: poNet, actualCosts: validActuals,
  });
  const hasRevenue = !!accounting.currentLiquidation || !!quotation || pos.length > 0;
  const source = accounting.currentLiquidation ? "SIGNED_LIQUIDATION_NET" : quotation ? "FINALIZED_QUOTATION_NET" : pos.length ? "CURRENT_PO_NET" : "NO_REVENUE_SOURCE";
  const sourceLabel = accounting.currentLiquidation ? "Thanh lý đã ký" : quotation ? "Báo giá đã chốt" : pos.length ? "PO hiện hành" : "Chưa có nguồn doanh thu";
  const revenue = metric(hasRevenue ? accounting.margin.revenueNet : null, !hasRevenue ? "CHUA_DU_DU_LIEU" : accounting.currentLiquidation ? "OK" : "TAM_TINH", source, sourceLabel);
  const budgets = Object.fromEntries(input.data.revisions.map(revision => [revision.id, summarizeIcRevision(revision)]));
  // Manager budget effect is independent of CEO approval/return/rejection.
  const effective = input.data.revisions.find(revision => revision.effective);
  const budget = effective ? budgets[effective.id] : null;
  const ic = metric(budget?.complete ? budget.amount.net : null, budget?.complete ? "OK" : "CHUA_DU_DU_LIEU", "EFFECTIVE_IC", "IC có hiệu lực sau Quản lý");
  const ac = metric(actuals.length && !invalidCount ? accounting.margin.incurredNet : null, !actuals.length ? "CHUA_GHI_NHAN_AC" : invalidCount ? "CHUA_DU_DU_LIEU" : "OK", "RECORDED_INCURRED_AC", "AC đã ghi nhận", "TRUOC_VAT", input.actualCostScope);
  const canCalculateProfit = hasRevenue && actuals.length > 0 && !invalidCount && input.actualCostScope === "PROJECT";
  const profitState: FinancialState = input.actualCostScope !== "PROJECT" ? "KHONG_DU_QUYEN" : !canCalculateProfit ? "CHUA_DU_DU_LIEU" : input.data.closed && !!accounting.currentLiquidation ? "OK" : "TAM_TINH";
  const profit = { ...metric(canCalculateProfit ? accounting.margin.netMargin : null, profitState, source, "Doanh thu trước VAT trừ AC đã ghi nhận trước VAT", "TRUOC_VAT", input.actualCostScope), percent: canCalculateProfit ? accounting.margin.percent : null };
  const hasGrossTarget = !!accounting.currentLiquidation || !!quotation;
  const receivable = {
    ...metric(hasGrossTarget ? accounting.receivable.outstandingGross : null, !hasGrossTarget ? "CHUA_DU_DU_LIEU" : accounting.currentLiquidation ? "OK" : "TAM_TINH", hasGrossTarget ? accounting.receivable.source : "NO_GROSS_RECEIVABLE_SOURCE", hasGrossTarget ? sourceLabel : "Chưa có nguồn công nợ gồm VAT", "GOM_VAT"),
    reference: !hasGrossTarget && pos.length ? { value: poNet, basis: "TRUOC_VAT" as const, source: "CURRENT_PO_NET" as const } : null,
    targetGross: hasGrossTarget ? accounting.receivable.targetGross : null,
    collectedGross: accounting.receivable.collectedGross,
  };
  let cash: FinancialSummary["cash"];
  try {
    const out = sum(input.cash.filter(row => row.direction === "OUT").map(row => decimal(row.amount)));
    const refunded = sum(input.cash.filter(row => row.direction === "IN").map(row => decimal(row.amount)));
    cash = { outGross: round(out), refundedGross: round(refunded), netOutGross: round(sum([out, { numerator: -refunded.numerator, denominator: refunded.denominator }])), basis: "GOM_VAT", scope: "PROJECT", transactions: input.cash.length };
  } catch {
    cash = { outGross: null, refundedGross: null, netOutGross: null, basis: "GOM_VAT", scope: "PROJECT", transactions: input.cash.length };
  }
  const budgetEstimateAccounting = hasRevenue && budget?.complete ? deriveCustomerAccounting({ liquidations: input.liquidations, cashIns: [], quotation: quotation ? { net: quotation.projection.amount.net, gross: quotation.projection.amount.gross } : null, purchaseOrderNet: poNet, actualCosts: [{ stableLineId: effective!.id, source: "normalized", cost: budget.amount }] }) : null;
  return {
    revenue, ic, ac, profit, receivable, actualCostCount: actuals.length, invalidActualCostCount: invalidCount,
    validActualCostSubtotalNet: accounting.margin.incurredNet, budgets, effectiveRevisionId: effective?.id ?? null,
    budgetEstimate: budgetEstimateAccounting ? { net: budgetEstimateAccounting.margin.netMargin, percent: budgetEstimateAccounting.margin.percent } : null,
    cash, accounting,
  };
}

export const FINANCIAL_STATE_LABELS: Record<FinancialState, string> = {
  OK: "Đã có dữ liệu", TAM_TINH: "Tạm tính", CHUA_DU_DU_LIEU: "Chưa đủ dữ liệu",
  CHUA_GHI_NHAN_AC: "Chưa ghi nhận AC", KHONG_DU_QUYEN: "Không đủ quyền xem đầy đủ",
};
export function displayFinancialMetric(value?: FinancialMetric) {
  return value?.value != null ? displayMoney(value.value) : FINANCIAL_STATE_LABELS[value?.state ?? "CHUA_DU_DU_LIEU"];
}
export function financialMetricHint(value?: FinancialMetric) {
  if (!value) return "Chưa đủ dữ liệu";
  return [value.sourceLabel, value.state === "TAM_TINH" ? "Tạm tính" : null, value.scope === "RESTRICTED" ? "Phạm vi được phép xem" : null].filter(Boolean).join(" · ");
}
