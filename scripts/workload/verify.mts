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
  [46, ["workloadTaskSteps.test.ts", "workloadTaskStepsSchema.integration.test.ts"]],
  [47, ["workloadTaskStepTemplates.integration.test.ts", "workloadUnit47.integration.test.ts"]],
  [48, ["workloadTemplateSteps.integration.test.ts", "workloadUnit48.integration.test.ts"]],
  [49, ["workloadShellParent.test.ts", "workloadUnit49.integration.test.ts"]],
  [50, ["workloadUnit50.integration.test.ts"]],
  [51, ["workloadStepHierarchy.test.ts", "workloadW64Schema.integration.test.ts"]],
  [52, ["workloadWorkRoles.integration.test.ts", "workloadUnit52.integration.test.ts"]],
  [53, ["workloadParentDates.integration.test.ts", "workloadGanttRows.test.ts"]],
  [54, ["workloadStepOrder.test.ts", "workloadStepStructure.test.ts", "workloadUnit54.integration.test.ts"]],
  [55, ["workloadStepShift.integration.test.ts", "workloadStepCloseGuard.test.ts"]],
  [56, ["workloadStepNotifications.test.ts", "workloadUnit56.integration.test.ts"]],
  [57, ["workloadUnit57.integration.test.ts"]],
  [58, ["workloadStepQuickEdit.test.ts"]],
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

export function historicalWorkloadFiles(through: "40" | "41") {
  const count = through === "40" ? 43 : 44;
  assert.equal(workloadByWave[count - 1][0], Number(through));
  return [...workloadByWave.slice(0, count).flatMap(([, files]) => files.map((file) => "tests/" + file)),
    ...crmRegression.map((file) => "tests/" + file)];
}

function fullWorkloadFilesThrough(unit: 50 | 57, expectedWaves: number) {
  const waveCount = workloadByWave.findIndex(([wave]) => wave === unit) + 1;
  assert.equal(waveCount, expectedWaves);
  return [
    ...workloadByWave.slice(0, waveCount).flatMap(([, files]) => files.map((name) => "tests/" + name)),
    ...crmRegression.map((file) => "tests/" + file),
  ];
}

export const fullWorkloadFilesThrough50 = () => fullWorkloadFilesThrough(50, 49);
export const fullWorkloadFilesThrough57 = () => fullWorkloadFilesThrough(57, 56);

export function assertWorkloadGateReport(scope: Scope, report: GateReport, expected = requiredWorkloadFiles(scope)) {
  assert.equal(report.scope, scope);
  assert.equal(report.status, "passed");
  assert.equal(report.database, WORKLOAD_TEST_DATABASE);
  assert.deepEqual(report.requiredFiles, expected);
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
  const lastEvidenceWave = through === "40" ? 40 : 41;
  const waveCount = workloadByWave.findIndex(([unit]) => unit === lastEvidenceWave) + 1;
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
  assert.equal(git("cat-file", "-t", foundation.target_base_commit), "commit");
  git("merge-base", "--is-ancestor", foundation.target_base_commit, "HEAD");
  assert.equal(git("cat-file", "-t", foundation.source_commit), "commit");
  const stageAPin = "543ecdb50799cafd51931c342288eb7e51f8dfa3";
  assert.equal(git("cat-file", "-t", stageAPin), "commit");
  assert.ok(coverage.includes(stageAPin));

  assertWorkloadGateReport("core", await evidenceJson("workload-verify-core.json"));
  if (through === "41") {
    const original = await readFile(resolve(evidenceDirectory, "workload-verify-full.before-review-fix.json"));
    assert.equal(digest(original), "f259fd6630be9902ecf2fef2535eafe915ce38d5aca35054a587739d2820883c");
    const report = JSON.parse(original.toString("utf8")) as GateReport;
    assertWorkloadGateReport("full", report, historicalWorkloadFiles("41"));
    const baseline = await evidenceJson("wl41-before-full.json");
    assert.equal(report.fingerprint.tables, Object.keys(baseline).length);
    assert.equal(report.fingerprint.before, digest(JSON.stringify(baseline)));
  }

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

export const taskStepsBrowserCases = [
  "private-shared-permissions", "four-unplanned-steps-with-pic", "gantt-indentation", "scheduled-step-load-and-counts",
  "kanban-toggle", "status-progress-parent-unchanged", "parent-delete-denied", "event-template-independent",
] as const;

type TaskStepsBrowserReport = {
  passed: boolean;
  database: string;
  fingerprintEqual: boolean;
  cases: string[];
  errors: string[];
  checks: { name: string; width: number; status: number; scrollWidth: number; screenshot: string }[];
};

export function assertTaskStepsBrowserReport(report: TaskStepsBrowserReport) {
  assert.equal(report.passed, true);
  assert.equal(report.database, WORKLOAD_TEST_DATABASE);
  assert.equal(report.fingerprintEqual, true);
  assert.deepEqual(report.errors, []);
  assert.deepEqual([...report.cases].sort(), [...taskStepsBrowserCases].sort());
  const screens = report.checks.map(({ name, width, status, scrollWidth, screenshot }) => {
    assert.equal(status, 200);
    assert.ok(Number.isSafeInteger(scrollWidth) && scrollWidth > 0 && scrollWidth <= width);
    assert.equal(screenshot, name + "-" + width + ".png");
    return screenshot;
  });
  assert.deepEqual(screens.sort(), ["kanban-steps", "steps-dialog"].flatMap((name) =>
    [1280, 390].map((width) => name + "-" + width + ".png")).sort());
}

async function checkTaskStepsEvidence(directory: string) {
  const root = process.env.WORKLOAD_PLANNING_ROOT ?? planningDefault;
  for (const unit of [46, 47, 48, 49]) {
    const file = "18-wl-" + unit + "-SUMMARY.md";
    assert.match(await readFile(resolve(root, phaseDirectory, file), "utf8"), /^status: complete\r?$/m, file);
  }
  const json = async (name: string) => JSON.parse(await readFile(resolve(directory, name), "utf8"));
  const report: TaskStepsBrowserReport = await json("report.json");
  assertTaskStepsBrowserReport(report);
  const screenshots = report.checks.map(({ screenshot }) => screenshot);
  const manifest: Record<string, string> = await json("browser-sha256.json");
  assert.deepEqual(Object.keys(manifest).sort(), ["report.json", ...screenshots].sort());
  for (const file of ["report.json", ...screenshots]) {
    const bytes = await readFile(resolve(directory, file));
    assert.equal(digest(bytes), manifest[file], file);
    if (file !== "report.json") assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", file);
  }
  assertWorkloadGateReport("core", await json("workload-verify-core.json"));
  assertWorkloadGateReport("full", await json("workload-verify-full.json"), fullWorkloadFilesThrough50());
  assert.deepEqual(await json("historical-sha256-before.json"), await json("historical-sha256-after.json"));
  const migration = await json("migration-baseline.json");
  assert.deepEqual(migration.added, ["TaskStepTemplate", "TaskStepTemplateStep"]);
  assert.deepEqual(migration.removedEmpty, ["TaskChecklistItem", "TaskTemplate", "TaskTemplateStep"]);
  assert.deepEqual(migration.changedRetained, []);
  assert.equal(migration.legacyEnumPresent, false);
  const stageA = await json("stage-a/report.json");
  assert.equal(stageA.status, "technical_pass");
  assert.equal(stageA.database, WORKLOAD_TEST_DATABASE);
  assert.equal(stageA.workloadPlanningEnabled, false);
  assert.equal(stageA.fingerprintEqual, true);
  assert.match(await readFile(resolve(directory, "stage-a/prisma-status.log"), "utf8"), /schema is up to date/i);
  console.log("Workload evidence through wl-50 passed");
}

const w64Cases = [
  "catalog-permissions", "project-role-assignments", "role-template-overrides", "parent-with-unscheduled-steps",
  "manual-parent-range-and-reset", "gantt-numbering-preferences", "dependency-structural-guards", "dialog-parent-options",
  "gantt-drag-attach-detach-reorder", "step-shift-preview-lock-and-apply", "parent-close-warning-and-prompt",
  "person-balance-without-double-load", "step-notification-bell", "gantt-close-prompt-and-saved-filter",
  "steps-stay-editable-when-plans-need-approval",
] as const;

const w64Screens = [
  "role-catalog", "project-roles", "template-roles", "parent-unscheduled-steps", "parent-auto-rollup", "structure-blockers",
  "attach-parent-options", "gantt-structure-drag", "shift-preview", "close-parent", "person-balance", "step-notification-bell",
  "gantt-close-parent", "approval-phases", "approval-gantt-steps", "approval-shift-preview",
] as const;

// Chỉ có ở màn rộng: Gantt kéo thả và các thao tác trên dòng.
const w64WideOnly = new Set<string>([
  "gantt-drag-attach-detach-reorder", "gantt-close-prompt-and-saved-filter", "steps-stay-editable-when-plans-need-approval",
  "gantt-structure-drag", "gantt-close-parent", "approval-phases", "approval-gantt-steps", "approval-shift-preview",
]);

/** Bản Chromium gốc ngày 23/12/2026 bị lần chạy 02/01/2027 ghi đè, bản này thay thế. Các cổng khác vẫn đọc ở thư mục wl-57. */
export const W64_BROWSER_EVIDENCE = ".codex-tmp/wl57-evidence-v2";

export async function assertW64BrowserEvidence(directory: string) {
  const json = async (name: string) => JSON.parse(await readFile(resolve(directory, name), "utf8"));
  const report: Omit<TaskStepsBrowserReport, "cases"> & { mock: string; observations: { name: string; width: number }[] } = await json("report.json");
  assert.equal(report.passed, true);
  assert.equal(report.database, WORKLOAD_TEST_DATABASE);
  assert.equal(report.mock, "0094031");
  assert.equal(report.fingerprintEqual, true);
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.observations.map(({ name, width }) => name + "-" + width).sort(), [1280, 390].flatMap((width) =>
    w64Cases.filter((name) => width === 1280 || !w64WideOnly.has(name)).map((name) => name + "-" + width)).sort());
  const images = report.checks.map(({ name, width, status, scrollWidth, screenshot }) => {
    assert.equal(status, 200);
    assert.ok(Number.isSafeInteger(scrollWidth) && scrollWidth > 0 && scrollWidth <= width);
    assert.equal(screenshot, name + "-" + width + ".png");
    return screenshot;
  });
  const expected = [1280, 390].flatMap((width) =>
    w64Screens.filter((name) => width === 1280 || !w64WideOnly.has(name)).map((name) => name + "-" + width + ".png"));
  assert.deepEqual(images.sort(), expected.sort());
  const manifest: Record<string, string> = await json("browser-sha256.json");
  const files = ["report.json", ...expected];
  assert.deepEqual(Object.keys(manifest).sort(), [...files].sort());
  for (const name of files) {
    const bytes = await readFile(resolve(directory, name));
    assert.equal(digest(bytes), manifest[name], name);
    if (name.endsWith(".png")) assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", name);
  }
}

async function checkW64Evidence(directory: string) {
  const json = async (name: string) => JSON.parse(await readFile(resolve(directory, name), "utf8"));
  const root = process.env.WORKLOAD_PLANNING_ROOT ?? planningDefault;
  for (let unit = 51; unit <= 56; unit++) {
    const file = "18-wl-" + unit + "-SUMMARY.md";
    assert.match(await readFile(resolve(root, phaseDirectory, file), "utf8"), /^status: complete\r?$/m, file);
  }
  await assertW64BrowserEvidence(W64_BROWSER_EVIDENCE);
  const core = await json("workload-verify-core.json");
  const full = await json("workload-verify-full.json");
  assertWorkloadGateReport("core", core);
  assertWorkloadGateReport("full", full, fullWorkloadFilesThrough57());
  assert.equal(full.fingerprint.before, core.fingerprint.before);
  const migration = await json("migration-baseline.json");
  assert.deepEqual(migration.addedTables, ["ProjectWorkRole", "WorkRole"]);
  assert.deepEqual(migration.addedEnums, ["ParentDatesMode"]);
  assert.deepEqual(migration.addedNullableColumns, ["Task.parentDatesMode", "TaskStepTemplateStep.roleId"]);
  assert.deepEqual(migration.changedRetained, []);
  assert.deepEqual(migration.verifiedChecksums, { applied: 97, matched: 97 });
  assert.equal(migration.fingerprintEqualToWl51, true);
  assert.equal(migration.fingerprintSha256, full.fingerprint.before);
  const stageA = await json("stage-a/report.json");
  assert.equal(stageA.status, "technical_pass");
  assert.equal(stageA.workloadPlanningEnabled, false);
  assert.equal(stageA.database, WORKLOAD_TEST_DATABASE);
  assert.equal(stageA.fingerprintEqual, true);
  assert.ok(stageA.testCount > 0);
  assert.match(await readFile(resolve(directory, "migrate-status.log"), "utf8"), /schema is up to date/i);
  const historical: Record<string, string> = await json("historical-sha256-before.json");
  assert.deepEqual(historical, await json("historical-sha256-after.json"));
  for (const [file, hash] of Object.entries(historical)) {
    assert.ok(file.startsWith(".codex-tmp/") && !file.includes(".."), file);
    assert.equal(digest(await readFile(resolve(file))), hash, file);
  }
  for (const unit of [40, 41, 50]) {
    assert.match(await readFile(resolve(directory, "evidence-" + unit + ".log"), "utf8"), new RegExp("evidence through wl-" + unit + " passed"));
  }
  console.log("Workload evidence through wl-57 passed");
}
async function verify(scope: Scope, reportDirectory = evidenceDirectory) {
  // Preflight every required path before opening the database or starting a child.
  const files = await verifyWorkloadFiles(scope);
  if (!process.env.WORKLOAD_TEST_DATABASE_URL) process.loadEnvFile(resolve(evidenceDirectory, "workload-test.env"));
  const url = assertWorkloadTestDatabaseUrl(process.env.WORKLOAD_TEST_DATABASE_URL);
  const db = await createWorkloadTestDb(url);
  const results: { file: string; tests: number; skipped: number }[] = [];
  const oracles = new Set<string>();
  try {
    await mkdir(reportDirectory, { recursive: true });
    const reportFile = resolve(reportDirectory, "workload-verify-" + scope + ".json");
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
  if (args.length === 4 && args[0] === "--scope" && (args[1] === "core" || args[1] === "full") &&
      args[2] === "--report-dir" && args[3]) {
    return verify(args[1], args[3]);
  }
  const through = args[2]?.replace(/^(?:18-)?wl-/, "");
  if (args.length === 3 && args[0] === "--evidence" && args[1] === "--through" && (through === "40" || through === "41")) {
    return checkEvidence(through);
  }
  if (args.length === 5 && args[0] === "--evidence" && args[1] === "--through" && through === "50" &&
      args[3] === "--report-dir" && args[4]) return checkTaskStepsEvidence(args[4]);
  if (args.length === 5 && args[0] === "--evidence" && args[1] === "--through" && through === "57" &&
      args[3] === "--report-dir" && args[4]) return checkW64Evidence(args[4]);
  throw new Error("Usage: verify.mts [--scope core|full [--report-dir path] | --evidence --through 40|41 | --evidence --through 50|57 --report-dir path]");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(redactWorkloadDatabaseCredentials(error instanceof Error ? error.message : "Workload verification failed",
      process.env.WORKLOAD_TEST_DATABASE_URL));
    process.exitCode = 1;
  });
}
