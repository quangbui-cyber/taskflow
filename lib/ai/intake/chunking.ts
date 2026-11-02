import "server-only";

import type { IntakeSourceLocator, IntakeSourceSnapshot } from "./contracts";

export const INTAKE_PROVIDER_MAX_PRIMARY_CELLS = 1_500;
export const INTAKE_PROVIDER_MAX_CHARACTERS = 60_000;

export type IntakeProviderSourceEntry = {
  locator: IntakeSourceLocator;
  value: string;
  valueType: string;
  formula?: {
    formula: string;
    cachedValue: string | number | boolean | null;
    evaluatedValue: string | null;
    resultKind: "CACHED" | "SAFE_EVALUATED" | "UNSUPPORTED" | "HIDDEN_DEPENDENCY";
  };
};

export type IntakeProviderChunk = {
  snapshotId: string;
  chunkId: string;
  order: number;
  primary: IntakeProviderSourceEntry[];
  overlap: IntakeProviderSourceEntry[];
};

export function intakeLocatorKey(locator: IntakeSourceLocator) {
  return "sheet" in locator
    ? `cell:${locator.sheet}:${locator.cellRange}`
    : `text:${locator.blockId}:${locator.lineStart}:${locator.lineEnd}:${locator.charStart}:${locator.charEnd}`;
}

function sourceEntries(snapshot: IntakeSourceSnapshot) {
  const entries = new Map<string, IntakeProviderSourceEntry>();
  for (const cell of snapshot.visibleCells) {
    entries.set(intakeLocatorKey(cell.locator), {
      locator: cell.locator,
      value: cell.displayValue,
      valueType: cell.valueType,
      ...(cell.formula ? { formula: cell.formula } : {}),
    });
  }
  for (const block of snapshot.textBlocks) {
    entries.set(intakeLocatorKey(block.locator), {
      locator: block.locator,
      value: block.text,
      valueType: block.kind,
    });
  }
  return entries;
}

function serializedLength(entries: IntakeProviderSourceEntry[]) {
  return JSON.stringify(entries).length;
}

function splitPrimary(entries: IntakeProviderSourceEntry[]) {
  const batches: IntakeProviderSourceEntry[][] = [];
  let current: IntakeProviderSourceEntry[] = [];
  for (const entry of entries) {
    const proposed = [...current, entry];
    if (
      current.length > 0 &&
      (proposed.length > INTAKE_PROVIDER_MAX_PRIMARY_CELLS ||
        serializedLength(proposed) > INTAKE_PROVIDER_MAX_CHARACTERS)
    ) {
      batches.push(current);
      current = [entry];
    } else {
      current = proposed;
    }
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

export function buildIntakeProviderChunks(snapshot: IntakeSourceSnapshot): IntakeProviderChunk[] {
  const byLocator = sourceEntries(snapshot);
  const primarySeen = new Set<string>();
  const result: IntakeProviderChunk[] = [];
  for (const sourceChunk of [...snapshot.chunks].sort((a, b) => a.order - b.order)) {
    const primary = sourceChunk.primaryLocators.map((locator) => {
      const key = intakeLocatorKey(locator);
      if (primarySeen.has(key)) throw new Error(`Duplicate primary source locator: ${key}`);
      const entry = byLocator.get(key);
      if (!entry) throw new Error(`Primary source locator is missing: ${key}`);
      primarySeen.add(key);
      return entry;
    });
    const overlap = sourceChunk.overlapLocators.map((locator) => {
      const key = intakeLocatorKey(locator);
      const entry = byLocator.get(key);
      if (!entry) throw new Error(`Overlap source locator is missing: ${key}`);
      return entry;
    });
    splitPrimary(primary).forEach((batch, index) => {
      result.push({
        snapshotId: snapshot.snapshotId,
        chunkId: index === 0 ? sourceChunk.chunkId : `${sourceChunk.chunkId}-${index + 1}`,
        order: result.length,
        primary: batch,
        overlap,
      });
    });
  }
  const expected = [...byLocator.keys()];
  if (expected.some((key) => !primarySeen.has(key)) || primarySeen.size !== expected.length) {
    throw new Error("Provider chunk coverage is incomplete.");
  }
  return result;
}
