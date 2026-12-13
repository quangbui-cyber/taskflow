import "server-only";

import { calculateLineCost, totals } from "@/lib/costflow/money";
import type { NormalizedExcelIntake } from "@/lib/costflow/excelIntake";
import type { IntakeAdvisoryWarningSchema, IntakeSourceSnapshot } from "./contracts";
import type { z } from "zod/v4";

type Warning = z.infer<typeof IntakeAdvisoryWarningSchema>;

export function reconcileFormulaEvidence(
  snapshot: IntakeSourceSnapshot,
  normalized: NormalizedExcelIntake | null,
): Warning[] {
  if (!normalized) return [];
  const calculated = normalized.rows.flatMap((row) => {
    if (
      row.rowType !== "ITEM" || row.sell.quantity === null || row.sell.unitPrice === null ||
      row.sell.vatPercent === null || row.sell.basis === null
    ) return [];
    try {
      return [calculateLineCost({
        quantity: row.sell.quantity,
        days: row.sell.days ?? "1",
        unitPrice: row.sell.unitPrice,
        vatPercent: row.sell.vatPercent,
        basis: row.sell.basis,
      })];
    } catch {
      return [];
    }
  });
  const canonical = calculated.length > 0 ? totals(calculated) : null;
  if (!canonical) return [];
  const authoritativeValues = new Set([canonical.net, canonical.vat, canonical.gross]);
  return snapshot.visibleCells.flatMap((cell, index) => {
    if (!cell.formula) return [];
    const observed = cell.formula.evaluatedValue ?? (
      typeof cell.formula.cachedValue === "number" || typeof cell.formula.cachedValue === "string"
        ? String(cell.formula.cachedValue)
        : null
    );
    if (observed !== null && authoritativeValues.has(observed)) return [];
    return [{
      warningId: `formula-${index + 1}`,
      code: "FORMULA_MISMATCH" as const,
      group: "FORMULA" as const,
      message: "Tổng/công thức trong nguồn chỉ dùng để đối chiếu và khác kết quả máy chủ tính từ dữ liệu nguyên thủy.",
      locators: [cell.locator],
    }];
  });
}
