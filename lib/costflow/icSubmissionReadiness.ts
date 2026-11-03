import { draftLineIssues } from "./budgetDraft";
import { parameterFinalizationIssues } from "./quotationParameters";
import type { PairedRow } from "./types";
import type { QuotationParameterSnapshot } from "./quotationParameters";

export function icSubmissionReadiness(rows: PairedRow[], parameters: QuotationParameterSnapshot | undefined, evidenceIds: string[]) {
  const leaves = rows.filter(row => row.rowType !== "GROUP" && !rows.some(child => child.parentItemId === row.itemId));
  const known = new Set(evidenceIds);
  const incomplete = leaves.filter(row => {
    try { return draftLineIssues({ ...row.buy, description: row.name || row.description }).length > 0; } catch { return true; }
  });
  const missingFiles = leaves.filter(row => !row.buy.evidenceIds.length);
  const invalidFiles = [...new Set(leaves.flatMap(row => row.buy.evidenceIds))].filter(id => !known.has(id));
  return { count: leaves.length, incomplete: incomplete.map(row => row.name || row.description || "Hạng mục chưa đặt tên"),
    missingFiles: missingFiles.map(row => row.name || row.description || "Hạng mục chưa đặt tên"),
    invalidFiles: invalidFiles.length, parameterIssues: parameterFinalizationIssues(rows, parameters, "buy").map(issue => issue.message) };
}
