import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { assertW64BrowserEvidence, W64_BROWSER_EVIDENCE, assertWorkloadGateReport, fullWorkloadFilesThrough50 } from "../scripts/workload/verify.mjs";
import { createWorkloadTestDb } from "./helpers/workloadTestDb";

test("W-64 Chromium report covers both viewports and matches the PNG checksums", async () => {
  const db = await createWorkloadTestDb();
  try {
    await assertW64BrowserEvidence(W64_BROWSER_EVIDENCE);
  } finally {
    await db.$disconnect();
  }
});

test("W-63 evidence remains valid for its wave and cannot satisfy the W-64 file scope", async () => {
  const report = JSON.parse(await readFile(".codex-tmp/wl50-evidence/workload-verify-full.json", "utf8"));
  assertWorkloadGateReport("full", report, fullWorkloadFilesThrough50());
  assert.throws(() => assertWorkloadGateReport("full", report));
});
