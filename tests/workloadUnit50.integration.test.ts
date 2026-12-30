import assert from "node:assert/strict";
import test from "node:test";
import {
  assertTaskStepsBrowserReport, assertWorkloadGateReport, historicalWorkloadFiles, requiredWorkloadFiles,
  taskStepsBrowserCases, workloadFlowOracles,
} from "../scripts/workload/verify.mjs";
import { WORKLOAD_TEST_DATABASE } from "./helpers/workloadTestDb";

test("the extended registry preserves the pinned wl-41 scope and rejects it as W-63 full evidence", () => {
  const archived = historicalWorkloadFiles("41");
  const check = "a".repeat(64);
  const report = {
    scope: "full" as const, status: "passed", database: WORKLOAD_TEST_DATABASE,
    requiredFiles: archived, results: archived.map((file) => ({ file, tests: 1, skipped: 0 })),
    failures: [], tests: archived.length, skipped: 0, oracles: workloadFlowOracles,
    fingerprint: { tables: 136, before: check, after: check, drift: [] },
  };
  assert.equal(archived.length, 91);
  assert.equal(historicalWorkloadFiles("40").length, 90);
  assert.equal(requiredWorkloadFiles("core").length, 88);
  assert.ok(requiredWorkloadFiles("full").includes("tests/workloadUnit50.integration.test.ts"));
  assert.doesNotThrow(() => assertWorkloadGateReport("full", report, archived));
  assert.throws(() => assertWorkloadGateReport("full", report));
});

test("browser evidence requires two viewports, zero errors, stable data and all W-63 checks", () => {
  const report = {
    passed: true, database: WORKLOAD_TEST_DATABASE, fingerprintEqual: true,
    errors: [], cases: [...taskStepsBrowserCases],
    checks: ["steps-dialog", "kanban-steps"].flatMap((name) => [1280, 390].map((width) => ({
      name, width, status: 200, scrollWidth: width, screenshot: name + "-" + width + ".png",
    }))),
  };
  assert.doesNotThrow(() => assertTaskStepsBrowserReport(report));
  assert.throws(() => assertTaskStepsBrowserReport({ ...report, errors: ["failure"] }));
  assert.throws(() => assertTaskStepsBrowserReport({ ...report, fingerprintEqual: false }));
  assert.throws(() => assertTaskStepsBrowserReport({ ...report, checks: report.checks.slice(1) }));
  assert.throws(() => assertTaskStepsBrowserReport({ ...report, cases: report.cases.slice(1) }));
});
