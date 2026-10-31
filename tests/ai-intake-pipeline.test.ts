import assert from "node:assert/strict";
import test from "node:test";

import {
  INTAKE_PROVIDER_MAX_CHARACTERS,
  INTAKE_PROVIDER_MAX_PRIMARY_CELLS,
  buildIntakeProviderChunks,
} from "@/lib/ai/intake/chunking";
import {
  buildIntakeProviderPayload,
  rehydrateIntakeToken,
  validateIntakeProviderOutput,
} from "@/lib/ai/intake/providerPayload";
import { INTAKE_SNAPSHOT_VERSION, type IntakeSourceSnapshot } from "@/lib/ai/intake/contracts";

function workbookSnapshot(): IntakeSourceSnapshot {
  const cells = [
    ["A1", "Hạng mục"],
    ["B1", "Số lượng"],
    ["A2", "Sân khấu"],
    ["B2", "2"],
  ].map(([cellRange, displayValue]) => ({
    locator: { sheet: "Báo giá", cellRange },
    valueType: "STRING" as const,
    rawValue: displayValue,
    displayValue,
    numberFormat: "General",
    mergeAnchor: null,
    formula: null,
  }));
  return {
    version: INTAKE_SNAPSHOT_VERSION,
    snapshotId: "snapshot-pipeline",
    sourceKind: "XLSX",
    sourceHash: "a".repeat(64),
    visibleCells: cells,
    textBlocks: [],
    hiddenLocators: [{ kind: "ROW", sheet: "Báo giá", index: 9, count: 1 }],
    mergedRanges: [],
    maskedTokens: [{
      token: "[[BANK_ACCOUNT:abcdef123456]]",
      type: "BANK_ACCOUNT",
      locator: { sheet: "Báo giá", cellRange: "A2" },
    }],
    chunks: [
      {
        chunkId: "source-1",
        order: 0,
        primaryLocators: cells.slice(0, 2).map((cell) => cell.locator),
        overlapLocators: [],
      },
      {
        chunkId: "source-2",
        order: 1,
        primaryLocators: cells.slice(2).map((cell) => cell.locator),
        overlapLocators: cells.slice(0, 2).map((cell) => cell.locator),
      },
    ],
    warnings: ["HIDDEN_CONTENT_EXCLUDED"],
  };
}

test("builds complete bounded provider chunks without hidden or reverse-token data", () => {
  assert.equal(INTAKE_PROVIDER_MAX_PRIMARY_CELLS, 1_500);
  assert.equal(INTAKE_PROVIDER_MAX_CHARACTERS, 60_000);
  const chunks = buildIntakeProviderChunks(workbookSnapshot());
  const primary = chunks.flatMap((chunk) => chunk.primary.map((entry) => `${entry.locator.sheet}:${entry.locator.cellRange}`));
  assert.deepEqual(primary, ["Báo giá:A1", "Báo giá:B1", "Báo giá:A2", "Báo giá:B2"]);
  assert.equal(new Set(primary).size, primary.length);
  assert.equal(chunks[1]?.overlap.length, 2);
  const serialized = JSON.stringify(chunks);
  assert.doesNotMatch(serialized, /hidden sentinel|reverse|tokenMap|rawBytes/i);
  assert.doesNotMatch(serialized, /hiddenLocators/);
});

test("wraps source as untrusted data and rejects output outside the authorized chunk", () => {
  const chunk = buildIntakeProviderChunks(workbookSnapshot())[0]!;
  const payload = buildIntakeProviderPayload(workbookSnapshot(), chunk, "PAIRED");
  assert.match(payload.delimiterStart, /SOURCE_DATA_UNTRUSTED/);
  assert.match(payload.delimiterEnd, /SOURCE_DATA_UNTRUSTED/);
  assert.equal("role" in payload, false);

  const valid = {
    targetKind: "PAIRED",
    rows: [{
      candidateRowId: "row-1",
      parentCandidateRowId: null,
      rowType: "ITEM",
      level: 1,
      fields: {
        name: { value: "Sân khấu", locators: [{ sheet: "Báo giá", cellRange: "A1" }], confidence: 0.8 },
      },
    }],
    warnings: [],
  };
  assert.equal(validateIntakeProviderOutput(payload, valid).rows.length, 1);
  assert.throws(() => validateIntakeProviderOutput(payload, {
    ...valid,
    rows: [{ ...valid.rows[0], fields: { name: { ...valid.rows[0].fields.name, locators: [{ sheet: "Báo giá", cellRange: "Z99" }] } } }],
  }), /outside the authorized chunk/);
  assert.throws(() => validateIntakeProviderOutput(payload, { ...valid, approve: true }), /provider output/i);
  assert.throws(() => validateIntakeProviderOutput(payload, {
    ...valid,
    rows: [{ ...valid.rows[0], fields: { grossTotal: { value: "100", locators: [{ sheet: "Báo giá", cellRange: "A1" }], confidence: 1 } } }],
  }), /derived total/i);
});

test("keeps prompt injection as source data and verifies tokens against a fresh reread", async () => {
  const snapshot = workbookSnapshot();
  snapshot.warnings = ["PROMPT_INJECTION_SUSPECTED"];
  const chunk = buildIntakeProviderChunks(snapshot)[0]!;
  const payload = buildIntakeProviderPayload(snapshot, chunk, "IC");
  assert.deepEqual(payload.securityWarnings, ["PROMPT_INJECTION_SUSPECTED"]);
  assert.equal(payload.targetKind, "IC");

  const token = snapshot.maskedTokens[0]!;
  assert.equal(await rehydrateIntakeToken(snapshot, token.token, token.locator, async () => "fresh-authorized-value"), "fresh-authorized-value");
  await assert.rejects(
    rehydrateIntakeToken(snapshot, "[[BANK_ACCOUNT:000000000000]]", token.locator, async () => "secret"),
    /token/i,
  );
});
