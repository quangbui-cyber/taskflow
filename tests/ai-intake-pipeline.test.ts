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
import { runIntakeCandidatePipeline } from "@/lib/ai/intake/candidatePipeline";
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
  const primary = chunks.flatMap((chunk) => chunk.primary.map((entry) => {
    assert.equal("sheet" in entry.locator, true);
    return "sheet" in entry.locator ? `${entry.locator.sheet}:${entry.locator.cellRange}` : "unexpected-text";
  }));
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

function threeChunkTextSnapshot(): IntakeSourceSnapshot {
  const blocks = ["Sân khấu", "Âm thanh", "Ánh sáng"].map((text, index) => ({
    blockId: `block-${index + 1}`,
    kind: "FREE_TEXT" as const,
    text,
    locator: {
      blockId: `block-${index + 1}`,
      lineStart: index + 1,
      lineEnd: index + 1,
      charStart: 0,
      charEnd: text.length,
    },
    warnings: [],
  }));
  return {
    version: INTAKE_SNAPSHOT_VERSION,
    snapshotId: "snapshot-text",
    sourceKind: "TEXT",
    sourceHash: "b".repeat(64),
    visibleCells: [],
    textBlocks: blocks,
    hiddenLocators: [],
    mergedRanges: [],
    maskedTokens: [],
    chunks: blocks.map((block, order) => ({
      chunkId: `chunk-${order + 1}`,
      order,
      primaryLocators: [block.locator],
      overlapLocators: [],
    })),
    warnings: [],
  };
}

test("keeps valid partial chunks and makes one bounded repair attempt", async () => {
  const calls: string[] = [];
  const result = await runIntakeCandidatePipeline(threeChunkTextSnapshot(), {
    targetKind: "QUOTATION",
    provider: async (payload, repair) => {
      calls.push(`${payload.chunkId}:${repair ? "repair" : "first"}`);
      if (payload.chunkId === "chunk-3") return { invalid: true };
      const source = payload.primary[0]!;
      return {
        targetKind: "QUOTATION",
        rows: [{
          candidateRowId: payload.chunkId,
          parentCandidateRowId: null,
          rowType: "ITEM",
          level: 1,
          fields: {
            name: { value: source.value, locators: [source.locator], confidence: 0.8 },
          },
        }],
        warnings: [],
      };
    },
  });
  assert.deepEqual(calls, ["chunk-1:first", "chunk-2:first", "chunk-3:first", "chunk-3:repair"]);
  assert.equal(result.candidate.rows.length, 2);
  assert.equal(result.candidate.unclassified.length, 1);
  assert.equal(result.stage, "NEEDS_INPUT");
});

test("malformed provider rows fail the whole chunk into locator-backed fallback", async () => {
  const result = await runIntakeCandidatePipeline(threeChunkTextSnapshot(), {
    targetKind: "QUOTATION",
    provider: async (payload) => ({
      targetKind: "QUOTATION",
      rows: [{
        candidateRowId: payload.chunkId,
        parentCandidateRowId: null,
        rowType: "ITEM",
        level: 1,
        fields: payload.chunkId === "chunk-1"
          ? {}
          : { name: { value: "Malformed", locators: [], confidence: 0.5 } },
      }],
      warnings: [],
    }),
  });
  assert.equal(result.stage, "NEEDS_INPUT");
  assert.equal(result.candidate.rows.length, 0);
  assert.equal(result.candidate.unclassified.length, 3);
  assert.equal(result.candidate.unclassified.every((item) => item.reason === "INVALID_PROVIDER_OUTPUT"), true);
  assert.equal(result.candidate.blockers.every((item) => item.locators.length > 0), true);
});

test("provider-disabled fallback preserves every source locator as editable input", async () => {
  const snapshot = threeChunkTextSnapshot();
  const result = await runIntakeCandidatePipeline(snapshot, {
    targetKind: "PAIRED",
  });
  assert.equal(result.stage, "NEEDS_INPUT");
  assert.equal(result.candidate.unclassified.length, 3);
  assert.equal(result.candidate.unclassified.flatMap((item) => item.locators).length, 3);
  assert.equal(result.candidate.blockers.some((item) => item.code === "MISSING_REQUIRED"), true);
});

test("formula evidence never replaces canonical primitive calculations", async () => {
  const snapshot = workbookSnapshot();
  snapshot.visibleCells.push({
    locator: { sheet: "Báo giá", cellRange: "E2" },
    valueType: "FORMULA",
    rawValue: "999999",
    displayValue: "999999",
    numberFormat: "0",
    mergeAnchor: null,
    formula: { formula: "=B2*C2", cachedValue: 999999, evaluatedValue: "999999", resultKind: "CACHED" },
  });
  snapshot.chunks[1]!.primaryLocators.push({ sheet: "Báo giá", cellRange: "E2" });
  const result = await runIntakeCandidatePipeline(snapshot, {
    targetKind: "QUOTATION",
    provider: async (payload) => ({
      targetKind: "QUOTATION",
      rows: payload.chunkId === "source-2" ? [{
        candidateRowId: "row-1",
        parentCandidateRowId: null,
        rowType: "ITEM",
        level: 1,
        fields: {
          name: { value: "Sân khấu", locators: [{ sheet: "Báo giá", cellRange: "A2" }], confidence: 1 },
          "sell.quantity": { value: "2", locators: [{ sheet: "Báo giá", cellRange: "B2" }], confidence: 1 },
          "sell.days": { value: "1", locators: [{ sheet: "Báo giá", cellRange: "B2" }], confidence: 1 },
          "sell.unitPrice": { value: "100", locators: [{ sheet: "Báo giá", cellRange: "B2" }], confidence: 1 },
          "sell.vatPercent": { value: "8", locators: [{ sheet: "Báo giá", cellRange: "B2" }], confidence: 1 },
          "sell.basis": { value: "NET", locators: [{ sheet: "Báo giá", cellRange: "B2" }], confidence: 1 },
        },
      }] : [],
      warnings: [],
    }),
  });
  assert.equal(result.canonical?.rows[0]?.sell.unitPrice, "100");
  assert.equal(result.candidate.warnings.some((item) => item.code === "FORMULA_MISMATCH"), true);
  assert.equal("grossTotal" in (result.candidate.rows[0]?.fields ?? {}), false);
});
