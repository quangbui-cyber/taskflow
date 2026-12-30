import { spawnSync } from "node:child_process";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertWorkloadTestDatabaseUrl,
  createWorkloadTestDb,
  redactWorkloadDatabaseCredentials,
  workloadTestEnvironment,
} from "../../tests/helpers/workloadTestDb";

type TestMode = "unit" | "integration";

// Future entries define the planned registry. A targeted run requires only its requested file.
export const workloadTestSuites = {
  foundation: [
    "tests/features.test.ts",
    "tests/projectPolicy.test.ts",
    "tests/workloadFoundation.test.ts",
    "tests/workloadHarness.test.ts",
    "tests/workloadUnit02.test.ts",
  ],
  timeline: [
    "tests/workloadTaskPlan.test.ts",
    "tests/workloadTimelineSchema.integration.test.ts",
    "tests/workloadUnit04.integration.test.ts",
    "tests/workloadMilestoneConstraints.integration.test.ts",
    "tests/workloadDependencies.test.ts",
    "tests/workloadTimelineAccess.integration.test.ts",
    "tests/workloadUnit06.integration.test.ts",
    "tests/workloadTimeline.integration.test.ts",
    "tests/workloadUnit08.integration.test.ts",
  ],
  portfolio: [
    "tests/workloadPortfolio.test.ts",
    "tests/workloadPortfolio.integration.test.ts",
    "tests/workloadUnit09.integration.test.ts",
  ],
  settings: [
    "tests/workloadProgramSchema.integration.test.ts",
    "tests/workloadResponsibilitySchema.integration.test.ts",
    "tests/workloadEffortSchema.integration.test.ts",
    "tests/workloadSupportSchema.integration.test.ts",
    "tests/workloadRevisionSchema.integration.test.ts",
    "tests/workloadAccess.integration.test.ts",
    "tests/workloadUnit18.integration.test.ts",
    "tests/workloadSettings.integration.test.ts",
    "tests/workloadSettings.test.ts",
    "tests/workloadUnit19.integration.test.ts",
    "tests/workloadSettingsUi.integration.test.ts",
    "tests/workloadUnit33.integration.test.ts",
  ],
  participations: [
    "tests/workloadParticipation.integration.test.ts",
    "tests/workloadParticipation.test.ts",
    "tests/workloadUnit20.integration.test.ts",
    "tests/workloadSupportDecision.integration.test.ts",
    "tests/workloadUnit21.integration.test.ts",
    "tests/workloadReview.integration.test.ts",
    "tests/workloadUnit22.integration.test.ts",
    "tests/workloadDraftStorage.integration.test.ts",
    "tests/workloadUnit23.integration.test.ts",
  ],
  engine: [
    "tests/workloadCoverage.test.ts",
    "tests/workloadUnit25.integration.test.ts",
    "tests/workloadEngine.test.ts",
    "tests/workloadUnit26.integration.test.ts",
    "tests/workloadAccounting.integration.test.ts",
    "tests/workloadPreview.test.ts",
    "tests/workloadUnit27.integration.test.ts",
  ],
  planning: [
    "tests/workloadTaskSteps.test.ts",
    "tests/workloadTaskStepsSchema.integration.test.ts",
    "tests/workloadTaskStepTemplates.integration.test.ts",
    "tests/workloadUnit47.integration.test.ts",
    "tests/workloadTemplateSteps.integration.test.ts",
    "tests/workloadUnit48.integration.test.ts",
    "tests/workloadShellParent.test.ts",
    "tests/workloadUnit49.integration.test.ts",
    "tests/workloadUnit50.integration.test.ts",
    "tests/workloadStepHierarchy.test.ts",
    "tests/workloadW64Schema.integration.test.ts",
    "tests/workloadWorkRoles.integration.test.ts",
    "tests/workloadUnit52.integration.test.ts",
    "tests/workloadParentDates.integration.test.ts",
    "tests/workloadGanttRows.test.ts",
    "tests/workloadStepOrder.test.ts",
    "tests/workloadStepStructure.test.ts",
    "tests/workloadUnit54.integration.test.ts",
    "tests/workloadStepShift.integration.test.ts",
    "tests/workloadStepCloseGuard.test.ts",
    "tests/workloadStepQuickEdit.test.ts",
    "tests/workloadStepNotifications.test.ts",
    "tests/workloadUnit56.integration.test.ts",
    "tests/workloadUnit57.integration.test.ts",
    "tests/workloadUnit07.integration.test.ts",
    "tests/workloadUnit10.integration.test.ts",
    "tests/workloadRevisionBootstrap.integration.test.ts",
    "tests/workloadRevisionActivation.integration.test.ts",
    "tests/workloadUnit24.integration.test.ts",
    "tests/workloadTaskReview.test.ts",
    "tests/workloadUnit42.integration.test.ts",
    "tests/workloadExecutionParty.test.ts",
    "tests/workloadUnit44.integration.test.ts",
    "tests/workloadUnit45.integration.test.ts",
    "tests/workloadScheduling.integration.test.ts",
    "tests/workloadUnit28.integration.test.ts",
    "tests/workloadPlanning.integration.test.ts",
    "tests/workloadUnit29.integration.test.ts",
    "tests/workloadPlanningViews.integration.test.ts",
    "tests/workloadUnit30.integration.test.ts",
  ],
  balance: [
    "tests/workloadBalance.integration.test.ts",
    "tests/workloadUnit31.integration.test.ts",
    "tests/workloadWeekly.integration.test.ts",
    "tests/workloadUnit32.integration.test.ts",
  ],
  levels: [
    "tests/workloadDemand.integration.test.ts",
    "tests/workloadResourceScenarios.integration.test.ts",
    "tests/workloadLevels.integration.test.ts",
    "tests/workloadUnit36.integration.test.ts",
  ],
  crm: [
    "tests/workloadCrm.integration.test.ts",
    "tests/workloadUnit37.integration.test.ts",
  ],
  worker: [
    "tests/workloadTaskReviewStatus.test.ts",
    "tests/workloadUnit43.integration.test.ts",
    "tests/workloadWorker.integration.test.ts",
    "tests/workloadUnit38.integration.test.ts",
  ],
  flow: [
    "tests/workloadStageA.integration.test.ts",
    "tests/workloadUnit11.integration.test.ts",
    "tests/workloadFlow.integration.test.ts",
    "tests/workloadUnit39.integration.test.ts",
    "tests/workloadUnit40.integration.test.ts",
    "tests/workloadUnit41.integration.test.ts",
  ],
} satisfies Record<string, readonly string[]>;

type TestSuite = keyof typeof workloadTestSuites;
const usage = "Usage: node --import tsx scripts/workload/test.mts <unit|integration> --suite <name> [--file <registered-file>]";

export function registeredWorkloadTests(mode: TestMode, suite: TestSuite): readonly string[] {
  return workloadTestSuites[suite].filter((file) => file.endsWith(".integration.test.ts") === (mode === "integration"));
}

function parseArguments(args: string[]): { mode: TestMode; suite: TestSuite; file?: string } {
  const [mode, suiteFlag, suite, fileFlag, file] = args;
  if (
    (mode !== "unit" && mode !== "integration") ||
    suiteFlag !== "--suite" ||
    !Object.hasOwn(workloadTestSuites, suite ?? "") ||
    (args.length !== 3 && (args.length !== 5 || fileFlag !== "--file" || !file))
  ) {
    throw new Error(usage);
  }
  return { mode, suite: suite as TestSuite, file: file?.replaceAll("\\", "/") };
}

export function runRequiredWorkloadTest(file: string, mode: TestMode, databaseUrl?: string, nativeCrm = false): string {
  const env = workloadTestEnvironment(process.env, databaseUrl);
  if (nativeCrm && mode === "integration") env.TASKFLOW_TEST_DATABASE_URL = assertWorkloadTestDatabaseUrl(databaseUrl);
  const child = spawnSync(process.execPath, [
    "--import", "tsx",
    "--test", "--test-reporter=tap",
    ...(mode === "integration" ? ["--test-concurrency=1"] : []),
    file,
  ], {
    cwd: process.cwd(),
    env,
    encoding: "utf8",
    timeout: 300_000,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  });

  const output = redactWorkloadDatabaseCredentials(
    [child.stdout?.trimEnd(), child.stderr?.trimEnd()].filter(Boolean).join("\n"),
    databaseUrl,
  );
  const summary = (field: string) => {
    const match = child.stdout?.match(new RegExp(`^# ${field} (\\d+)\\s*$`, "m"));
    return match ? Number(match[1]) : NaN;
  };
  if (child.error || child.signal || child.status !== 0) {
    throw new Error(`Workload test process did not pass (${child.error?.name ?? child.signal ?? child.status}).\n${output}`);
  }
  // Node counts a file with no registered tests as one synthetic passing test.
  const subtests = [...(child.stdout ?? "").matchAll(/^# Subtest: (.+)$/gm)];
  const onlyTestName = subtests.length === 1 ? subtests[0][1] : undefined;
  const syntheticFileTest = onlyTestName !== undefined &&
    resolve(onlyTestName.replace(/\\+/g, "/")) === resolve(file);
  const tests = summary("tests");
  if (syntheticFileTest || !(tests > 0) || summary("pass") !== tests ||
      ["fail", "cancelled", "skipped", "todo"].some((field) => summary(field) !== 0)) {
    throw new Error(`Required Workload file must pass at least one test with zero skips or todos.\n${output}`);
  }
  return output;
}

async function main(): Promise<void> {
  const { mode, suite, file } = parseArguments(process.argv.slice(2));
  const registered = registeredWorkloadTests(mode, suite);
  if (file && !registered.includes(file)) {
    throw new Error("The requested file is not registered for this Workload suite and mode");
  }
  const files = file ? [file] : registered;
  if (files.length === 0) throw new Error("This Workload suite and mode have no required test files");
  const databaseUrl = mode === "integration"
    ? assertWorkloadTestDatabaseUrl(process.env.WORKLOAD_TEST_DATABASE_URL)
    : undefined;
  for (const path of files) {
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) throw new Error(`Required Workload test file is missing: ${path}`);
  }

  if (databaseUrl) {
    const db = await createWorkloadTestDb(databaseUrl);
    await db.$disconnect();
  }
  for (const path of files) console.log(runRequiredWorkloadTest(path, mode, databaseUrl));
}

if (process.argv[1] && import.meta.url && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "Workload tests failed");
    process.exitCode = 1;
  });
}
