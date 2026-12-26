import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fingerprintWorkloadDatabase } from "./fingerprint.mjs";
import { runRequiredWorkloadTest, workloadTestSuites } from "./test.mjs";
import { assertWorkloadTestDatabaseUrl, createWorkloadTestDb, redactWorkloadDatabaseCredentials,
  WORKLOAD_TEST_DATABASE } from "../../tests/helpers/workloadTestDb";

type Scope = "core" | "full";
const phaseDirectory = ".planning/phases/18-workload-and-project-coordination";
const planningDefault = "C:/Users/ADMIN/Documents/ChatGPT/MYCREATIVE";
const evidenceDirectory = ".codex-tmp";

const workloadByWave = [
  [2, ["features.test.ts", "projectPolicy.test.ts", "workloadFoundation.test.ts", "workloadHarness.test.ts", "workloadUnit02.test.ts"]],
  [3, ["workloadTaskPlan.test.ts", "workloadTimelineSchema.integration.test.ts"]],
  [4, ["workloadUnit04.integration.test.ts"]],
  [5, ["workloadMilestoneConstraints.integration.test.ts"]],
  [6, ["workloadTimelineAccess.integration.test.ts", "workloadDependencies.test.ts", "workloadUnit06.integration.test.ts"]],
  [7, ["workloadUnit07.integration.test.ts"]],
  [8, ["workloadTimeline.integration.test.ts", "workloadUnit08.integration.test.ts"]],
  [9, ["workloadPortfolio.integration.test.ts", "workloadPortfolio.test.ts", "workloadUnit09.integration.test.ts"]],
  [10, ["workloadUnit10.integration.test.ts"]],
  [11, ["workloadStageA.integration.test.ts", "workloadUnit11.integration.test.ts"]],
  [12, ["workloadProgramSchema.integration.test.ts"]],
  [13, ["workloadResponsibilitySchema.integration.test.ts"]],
  [14, ["workloadEffortSchema.integration.test.ts"]],
  [15, ["workloadSupportSchema.integration.test.ts"]],
  [16, ["workloadRevisionSchema.integration.test.ts"]],
  [17, ["workloadRevisionBootstrap.integration.test.ts"]],
  [18, ["workloadAccess.integration.test.ts", "workloadUnit18.integration.test.ts"]],
  [19, ["workloadSettings.test.ts", "workloadSettings.integration.test.ts", "workloadUnit19.integration.test.ts"]],
  [20, ["workloadParticipation.test.ts", "workloadParticipation.integration.test.ts", "workloadUnit20.integration.test.ts"]],
  [21, ["workloadSupportDecision.integration.test.ts", "workloadUnit21.integration.test.ts"]],
  [22, ["workloadReview.integration.test.ts", "workloadUnit22.integration.test.ts"]],
  [23, ["workloadDraftStorage.integration.test.ts", "workloadUnit23.integration.test.ts"]],
  [24, ["workloadRevisionActivation.integration.test.ts", "workloadUnit24.integration.test.ts"]],
  [42, ["workloadTaskReview.test.ts", "workloadUnit42.integration.test.ts"]],
  [43, ["workloadTaskReviewStatus.test.ts", "workloadUnit43.integration.test.ts"]],
  [44, ["workloadExecutionParty.test.ts", "workloadUnit44.integration.test.ts"]],
  [45, ["workloadUnit45.integration.test.ts"]],
  [25, ["workloadCoverage.test.ts", "workloadUnit25.integration.test.ts"]],
  [26, ["workloadEngine.test.ts", "workloadUnit26.integration.test.ts"]],
  [27, ["workloadPreview.test.ts", "workloadAccounting.integration.test.ts", "workloadUnit27.integration.test.ts"]],
  [28, ["workloadScheduling.integration.test.ts", "workloadUnit28.integration.test.ts"]],
  [29, ["workloadPlanning.integration.test.ts", "workloadUnit29.integration.test.ts"]],
  [30, ["workloadPlanningViews.integration.test.ts", "workloadUnit30.integration.test.ts"]],
  [31, ["workloadBalance.integration.test.ts", "workloadUnit31.integration.test.ts"]],
  [32, ["workloadWeekly.integration.test.ts", "workloadUnit32.integration.test.ts"]],
  [33, ["workloadSettingsUi.integration.test.ts", "workloadUnit33.integration.test.ts"]],
  [34, ["workloadDemand.integration.test.ts"]],
  [35, ["workloadResourceScenarios.integration.test.ts"]],
  [36, ["workloadLevels.integration.test.ts", "workloadUnit36.integration.test.ts"]],
  [37, ["workloadCrm.integration.test.ts", "workloadUnit37.integration.test.ts"]],
  [38, ["workloadWorker.integration.test.ts", "workloadUnit38.integration.test.ts", "workloadFlow.integration.test.ts"]],
  [39, ["workloadUnit39.integration.test.ts"]],
  [40, ["workloadUnit40.integration.test.ts"]],
  [41, ["workloadUnit41.integration.test.ts"]],
] as const;
const crmRegression = [
  "crmKpiInvariant.integration.test.ts",
  "crmOfficialReport.integration.test.ts",
  "crmOwnership.integration.test.ts",
  "crmAccess.integration.test.ts",
  "crmWin.integration.test.ts",
  "crmLegacyMigration.integration.test.ts",
  "crmLegacyCli.integration.test.ts",
  "taskTimeRange.test.ts",
  "crmReminders.integration.test.ts",
  "crmCron.integration.test.ts",
] as const;

export function requiredWorkloadFiles(scope: Scope) {
  const maxWaves = scope === "core" ? 41 : workloadByWave.length;
  const required = workloadByWave.slice(0, maxWaves).flatMap(([, files]) => files.map((file) => "tests/" + file));
  const registered = Object.values(workloadTestSuites).flat();
  const later = workloadByWave.slice(maxWaves).flatMap(([, files]) => files.map((file) => "tests/" + file));
  if (new Set(required).size !== required.length || registered.length !== required.length + later.length ||
    [...required, ...later].some((file) => !registered.some((entry) => entry === file)) ||
    Object.values(workloadTestSuites).some((files) => files.length === 0)) {
    throw new Error("Workload verification manifest and suite registry disagree");
  }
  return [...required, ...crmRegression.map((file) => "tests/" + file)];
}

export async function verifyWorkloadFiles(scope: Scope, cwd = process.cwd()) {
  const files = requiredWorkloadFiles(scope);
  for (const file of files) {
    if (!(await stat(resolve(cwd, file)).catch(() => null))?.isFile()) {
      throw new Error("Required Workload verification file is missing: " + file);
    }
  }
  return files;
}

export const workloadFlowOracles = [
  "CAL-01", "CAL-02", "CAL-03", "CAL-04", "COV-01", "COV-02", "TPL-01",
  "AUTH-01", "AUTH-02", "AUTH-03", "DRAFT-01", "VIEW-01",
] as const;

const browserSuites = [
  "wl40-browser", "wl40-proposal", "wl40-balance", "wl40-weekly", "wl40-settings",
  "wl40-demand", "wl40-execution-party", "wl40-draft", "wl40-accounting",
] as const;
const screenshots = ["overview", "schedule", "balance", "levels", "settings"].flatMap((screen) =>
  [1280, 390].map((width) => "wl40-browser/" + screen + "-" + width + ".png"));
export const workloadRuntimeArtifacts = [
  ...browserSuites.map((suite) => suite + "/report.json"),
  ...screenshots,
  "wl40-draft/draft-partial-1280.png", "wl40-accounting/accounting-1280.png",
  "wl40-demand/demand-1280.png", "wl40-demand/scenario-realized-390.png",
  "wl40-build-final.log", "wl40-boundary.log", "wl40-before.json", "wl40-after.json",
  "wl40-stage-a/report.json", "wl40-stage-a/prisma-status.log", "wl40-stage-a/build-app.log",
  "wl40-stage-a/timeline-browser.log", "wl40-stage-a/portfolio-browser.log",
] as const;

function digest(value: string | Buffer) {
  return createHash("sha256").update(value).digest("hex");
}

type GateReport = {
  scope: Scope; status: string; database: string;
  requiredFiles: readonly string[];
  results: readonly { file: string; tests: number; skipped: number }[];
  failures: readonly string[]; tests: number; skipped: number; oracles: readonly string[];
  fingerprint: { tables: number; before: string; after: string; drift: readonly string[] };
};

export function assertWorkloadGateReport(scope: Scope, report: GateReport) {
  assert.equal(report.scope, scope);
  assert.equal(report.status, "passed");
  assert.equal(report.database, WORKLOAD_TEST_DATABASE);
  assert.deepEqual(report.requiredFiles, requiredWorkloadFiles(scope));
  assert.deepEqual(report.results.map((item) => item.file), report.requiredFiles);
  assert.ok(report.results.every((item) => Number.isSafeInteger(item.tests) && item.tests > 0 && item.skipped === 0));
  assert.equal(report.tests, report.results.reduce((count, item) => count + item.tests, 0));
  assert.equal(report.skipped, 0);
  assert.deepEqual(report.oracles, [...workloadFlowOracles]);
  assert.deepEqual(report.failures, []);
  assert.ok(Number.isSafeInteger(report.fingerprint.tables) && report.fingerprint.tables > 0);
  assert.match(report.fingerprint.before, /^[a-f0-9]{64}$/);
  assert.equal(report.fingerprint.before, report.fingerprint.after);
  assert.deepEqual(report.fingerprint.drift, []);
}

async function evidenceJson(file: string) {
  return JSON.parse(await readFile(resolve(evidenceDirectory, file), "utf8"));
}

async function checkEvidence(through: "40" | "41") {
  const root = process.env.WORKLOAD_PLANNING_ROOT ?? planningDefault;
  const waveCount = through === "40" ? workloadByWave.length - 1 : workloadByWave.length;
  const units = [1, ...workloadByWave.slice(0, waveCount).map(([unit]) => unit)];
  for (const unit of units) {
    const file = "18-wl-" + String(unit).padStart(2, "0") + "-SUMMARY.md";
    assert.match(await readFile(resolve(root, phaseDirectory, file), "utf8"), /^status: complete\r?$/m, file);
  }
  const coverage = await readFile(resolve(root, phaseDirectory, "18-VERIFICATION.md"), "utf8");
  assert.match(coverage, through === "41" ? /^status: technical_pass\r?$/m : /^status: (in_progress|technical_pass)\r?$/m);
  const identifiers = [
    ...Array.from({ length: 9 }, (_, i) => "WL-0" + (i + 1)), "CFG-02",
    ...Array.from({ length: 56 }, (_, i) => "W-" + String(i + 1).padStart(2, "0")), "W-61", "W-62",
    ...Array.from({ length: 8 }, (_, i) => "R-0" + (i + 1)),
    ...workloadFlowOracles, "B2", "B3", "B4", "SA-PORT", "SA-TEMPLATE", "SA-EVENT", "SA-GATE",
    "SB-REVIEW", "SB-REMIND", "SB-PARTY", "SB-EFFORT",
  ];
  for (const id of identifiers) assert.ok(coverage.includes("| " + id + " |"), "Missing coverage row for " + id);
  assert.match(coverage, /^user_acceptance: pending\r?$/m);
  assert.match(coverage, /^production: not_deployed\r?$/m);

  const foundation = JSON.parse(await readFile(resolve(root, phaseDirectory, "18-FOUNDATION-PORT-MANIFEST.json"), "utf8"));
  const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8", windowsHide: true, timeout: 20_000 }).trim();
  assert.equal(git("rev-parse", "HEAD"), foundation.target_base_commit);
  assert.equal(git("cat-file", "-t", foundation.source_commit), "commit");
  const stageAPin = "543ecdb50799cafd51931c342288eb7e51f8dfa3";
  assert.equal(git("cat-file", "-t", stageAPin), "commit");
  assert.ok(coverage.includes(stageAPin));

  assertWorkloadGateReport("core", await evidenceJson("workload-verify-core.json"));
  if (through === "41") assertWorkloadGateReport("full", await evidenceJson("workload-verify-full.json"));

  const runtime = await evidenceJson("wl40-runtime-evidence.json");
  assert.equal(runtime.database, WORKLOAD_TEST_DATABASE);
  assert.equal(runtime.head, foundation.target_base_commit);
  assert.deepEqual(Object.keys(runtime.artifacts).sort(), [...workloadRuntimeArtifacts].sort());
  for (const file of workloadRuntimeArtifacts) {
    const bytes = await readFile(resolve(evidenceDirectory, file));
    assert.ok(bytes.length > 0, file);
    assert.equal(digest(bytes), runtime.artifacts[file], file);
    if (file.endsWith(".png")) assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", file);
  }
  const before = await evidenceJson("wl40-before.json");
  const after = await evidenceJson("wl40-after.json");
  assert.deepEqual(after, before);
  assert.equal(runtime.tables, Object.keys(before).length);
  for (const directory of browserSuites) {
    const result = await evidenceJson(directory + "/report.json");
    assert.equal(result.passed, true, directory);
    assert.deepEqual(result.errors, [], directory);
  }
  const browser = await evidenceJson("wl40-browser/report.json");
  assert.equal(browser.database, WORKLOAD_TEST_DATABASE);
  const distinct: string[] = browser.checks.map(({ page, width, status, scrollWidth }: {
    page: string; width: number; status: number; scrollWidth: number;
  }) => {
    assert.equal(status, 200);
    assert.ok(scrollWidth <= width + 1);
    return page + "@" + width;
  });
  assert.deepEqual(distinct.sort(), ["/workload", "/workload/schedule", "/workload/balance", "/workload/levels", "/workload/settings"]
    .flatMap((page) => [1280, 390].map((width) => page + "@" + width)).sort());
  assert.deepEqual(browser.worker, { applied: 1, needsReview: 1, unchangedAfterRetry: true });
  assert.deepEqual(browser.cron, { unauthorized: 401, fakeClock: 400, authorized: 200 });
  assert.equal(browser.masterFlagOff, true);
  const stageA = await evidenceJson("wl40-stage-a/report.json");
  assert.equal(stageA.status, "technical_pass");
  assert.equal(stageA.database, WORKLOAD_TEST_DATABASE);
  assert.equal(stageA.workloadPlanningEnabled, false);
  assert.equal(stageA.fingerprintEqual, true);
  assert.ok(stageA.testCount > 0);
  assert.match(await readFile(resolve(evidenceDirectory, "wl40-stage-a/prisma-status.log"), "utf8"), /schema is up to date/i);
  console.log("Workload evidence through wl-" + through + " passed");
}

async function verify(scope: Scope) {
  // Preflight every required path before opening the database or starting a child.
  const files = await verifyWorkloadFiles(scope);
  if (!process.env.WORKLOAD_TEST_DATABASE_URL) process.loadEnvFile(resolve(evidenceDirectory, "workload-test.env"));
  const url = assertWorkloadTestDatabaseUrl(process.env.WORKLOAD_TEST_DATABASE_URL);
  const db = await createWorkloadTestDb(url);
  const results: { file: string; tests: number; skipped: number }[] = [];
  const oracles = new Set<string>();
  try {
    await mkdir(evidenceDirectory, { recursive: true });
    const reportFile = resolve(evidenceDirectory, "workload-verify-" + scope + ".json");
    const before = await fingerprintWorkloadDatabase(db);
    const failures: string[] = [];
    for (const file of files) {
      const mode = file.endsWith(".integration.test.ts") ? "integration" : "unit";
      const nativeCrm = crmRegression.some((name) => file === "tests/" + name);
      console.log("### " + file);
      try {
        const output = runRequiredWorkloadTest(file, mode, url, nativeCrm);
        console.log(output);
        if (file === "tests/workloadFlow.integration.test.ts") {
          const subtests = [...output.matchAll(/^# Subtest: (.+)$/gm)].map(([, name]) => name);
          for (const oracle of workloadFlowOracles) {
            if (!subtests.some((name) => name.split(/[^A-Z0-9-]+/).includes(oracle))) {
              throw new Error("Required flow oracle was not executed: " + oracle);
            }
            oracles.add(oracle);
          }
        }
        results.push({ file, tests: Number(/^# tests (\d+)$/m.exec(output)?.[1]), skipped: 0 });
      } catch (error) {
        failures.push(file);
        console.error(redactWorkloadDatabaseCredentials(error instanceof Error ? error.message : "Test file failed", url));
        if (scope === "full" || JSON.stringify(await fingerprintWorkloadDatabase(db)) !== JSON.stringify(before)) break;
      }
    }
    const after = await fingerprintWorkloadDatabase(db);
    const drift = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((name) =>
      JSON.stringify(before[name]) !== JSON.stringify(after[name]));
    const report = { scope, database: WORKLOAD_TEST_DATABASE,
      status: failures.length || drift.length ? "failed" : "passed", requiredFiles: files, results, failures,
      tests: results.reduce((sum, item) => sum + item.tests, 0), skipped: 0, oracles: [...oracles],
      fingerprint: { tables: Object.keys(before).length, before: digest(JSON.stringify(before)),
        after: digest(JSON.stringify(after)), drift } };
    await writeFile(reportFile, JSON.stringify(report, null, 2) + "\n");
    if (drift.length) console.error("Nonfixture DB fingerprint changed: " + drift.join(", "));
    if (failures.length) throw new Error("Required Workload tests failed: " + failures.join(", "));
    if (drift.length) throw new Error("Workload database fingerprint changed");
    console.log(`Workload ${scope} passed (${report.tests} tests, 0 skip, ${report.fingerprint.tables} tables unchanged).`);
  } finally {
    await db.$disconnect();
  }
}

async function main(args: string[]) {
  if (!args.length || (args.length === 2 && args[0] === "--scope" && (args[1] === "core" || args[1] === "full"))) {
    return verify(args[1] === "full" ? "full" : "core");
  }
  const through = args[2]?.replace(/^(?:18-)?wl-/, "");
  if (args.length === 3 && args[0] === "--evidence" && args[1] === "--through" && (through === "40" || through === "41")) {
    return checkEvidence(through);
  }
  throw new Error("Usage: verify.mts [--scope core|full | --evidence --through 40|41]");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(redactWorkloadDatabaseCredentials(error instanceof Error ? error.message : "Workload verification failed",
      process.env.WORKLOAD_TEST_DATABASE_URL));
    process.exitCode = 1;
  });
}
