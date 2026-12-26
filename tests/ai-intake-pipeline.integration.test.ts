import assert from "node:assert/strict";
import test from "node:test";

import { INTAKE_SNAPSHOT_VERSION, type IntakeSourceSnapshot } from "@/lib/ai/intake/contracts";
import { runIntakeCandidatePipeline } from "@/lib/ai/intake/candidatePipeline";

test("known deterministic input and unfamiliar source converge on one candidate contract", async () => {
  const locator = { blockId: "block-1", lineStart: 1, lineEnd: 1, charStart: 0, charEnd: 9 };
  const snapshot: IntakeSourceSnapshot = {
    version: INTAKE_SNAPSHOT_VERSION,
    snapshotId: "integration-snapshot",
    sourceKind: "TEXT",
    sourceHash: "c".repeat(64),
    visibleCells: [],
    textBlocks: [{ blockId: "block-1", kind: "FREE_TEXT", text: "Sân khấu", locator, warnings: [] }],
    hiddenLocators: [],
    mergedRanges: [],
    maskedTokens: [],
    chunks: [{ chunkId: "chunk-1", order: 0, primaryLocators: [locator], overlapLocators: [] }],
    warnings: [],
  };
  const result = await runIntakeCandidatePipeline(snapshot, {
    targetKind: "PAIRED",
    deterministicInput: {
      schemaVersion: 4,
      source: { kind: "PASTE", sheet: "DAN_BANG", range: "A1:A2" },
      metadata: { projectName: "", customer: "", preparedAt: "", location: "" },
      rows: [{
        level: { value: "1", source: { sheet: "DAN_BANG", row: 2, column: 1, cell: "A2" } },
        rowType: { value: "ITEM", source: { sheet: "DAN_BANG", row: 2, column: 1, cell: "A2" } },
        parentRow: { value: "", source: { sheet: "DAN_BANG", row: 2, column: 1, cell: "A2" } },
        name: { value: "Sân khấu", source: { sheet: "DAN_BANG", row: 2, column: 1, cell: "A2" } },
        description: { value: "", source: { sheet: "DAN_BANG", row: 2, column: 1, cell: "A2" } },
        sell: {
          unit: { value: "gói", source: { sheet: "DAN_BANG", row: 2, column: 1, cell: "A2" } },
          quantity: { value: "1", source: { sheet: "DAN_BANG", row: 2, column: 1, cell: "A2" } },
          days: { value: "1", source: { sheet: "DAN_BANG", row: 2, column: 1, cell: "A2" } },
          unitPrice: { value: "100", source: { sheet: "DAN_BANG", row: 2, column: 1, cell: "A2" } },
          vatPercent: { value: "8", source: { sheet: "DAN_BANG", row: 2, column: 1, cell: "A2" } },
          basis: { value: "NET", source: { sheet: "DAN_BANG", row: 2, column: 1, cell: "A2" } },
          note: { value: "", source: { sheet: "DAN_BANG", row: 2, column: 1, cell: "A2" } },
        },
        buy: {
          unit: { value: "", source: { sheet: "DAN_BANG", row: 2, column: 1, cell: "A2" } },
          quantity: { value: "", source: { sheet: "DAN_BANG", row: 2, column: 1, cell: "A2" } },
          days: { value: "", source: { sheet: "DAN_BANG", row: 2, column: 1, cell: "A2" } },
          unitPrice: { value: "", source: { sheet: "DAN_BANG", row: 2, column: 1, cell: "A2" } },
          vatPercent: { value: "", source: { sheet: "DAN_BANG", row: 2, column: 1, cell: "A2" } },
          basis: { value: "", source: { sheet: "DAN_BANG", row: 2, column: 1, cell: "A2" } },
          note: { value: "", source: { sheet: "DAN_BANG", row: 2, column: 1, cell: "A2" } },
          supplier: { value: "", source: { sheet: "DAN_BANG", row: 2, column: 1, cell: "A2" } },
        },
      }],
    },
    provider: async () => ({ targetKind: "PAIRED", rows: [], warnings: [] }),
  });
  assert.equal(result.deterministicParseCount, 1);
  assert.equal(result.candidate.rows.length, 1);
  assert.equal(result.candidate.rows[0]?.fields.name.value, "Sân khấu");
  assert.equal(result.candidate.version, INTAKE_SNAPSHOT_VERSION);
});
