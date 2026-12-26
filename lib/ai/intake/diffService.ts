import "server-only";

import { createHash } from "node:crypto";

import { calculateLineCost } from "@/lib/costflow/money";
import type { PairedDraft, PairedRow } from "@/lib/costflow/types";
import { IntakeMaterialDiffSchema } from "./contracts";

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, nested]) => [key, canonical(nested)]));
  }
  return value;
}

export function intakeHash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}

function financialTotals(rows: readonly PairedRow[]) {
  let money = BigInt(0);
  let vat = BigInt(0);
  for (const row of rows) {
    if (row.rowType === "GROUP") continue;
    for (const side of [row.sell, row.buy]) {
      if (!side.quantity || !side.days || !side.unitPrice || !side.vatPercent) continue;
      const cost = calculateLineCost(side);
      money += BigInt(cost.gross);
      vat += BigInt(cost.vat);
    }
  }
  return { money, vat };
}

export function createIntakeMaterialDiff(
  before: PairedDraft,
  after: PairedDraft,
  warningChanges: { added: number; resolved: number } = { added: 0, resolved: 0 },
) {
  const beforeRows = new Map(before.rows.map((row) => [row.itemId, row]));
  const afterRows = new Map(after.rows.map((row) => [row.itemId, row]));
  const beforeTotals = financialTotals(before.rows);
  const afterTotals = financialTotals(after.rows);
  const rowsAdded = [...afterRows.keys()].filter((id) => !beforeRows.has(id)).length;
  const rowsRemoved = [...beforeRows.keys()].filter((id) => !afterRows.has(id)).length;
  const rowsChanged = [...afterRows.entries()].filter(([id, row]) => {
    const previous = beforeRows.get(id);
    return previous !== undefined && intakeHash(previous) !== intakeHash(row);
  }).length;
  return IntakeMaterialDiffSchema.parse({
    rowsAdded,
    rowsRemoved,
    rowsChanged,
    moneyDelta: (afterTotals.money - beforeTotals.money).toString(),
    vatDelta: (afterTotals.vat - beforeTotals.vat).toString(),
    structureChanged: rowsAdded > 0 || rowsRemoved > 0 || before.rows.some((row) => afterRows.get(row.itemId)?.parentItemId !== row.parentItemId),
    warningsAdded: warningChanges.added,
    warningsResolved: warningChanges.resolved,
  });
}
