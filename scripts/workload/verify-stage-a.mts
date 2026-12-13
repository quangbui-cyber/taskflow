import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Prisma } from "@prisma/client";
import {
  assertWorkloadTestDatabaseUrl, createWorkloadTestDb, redactWorkloadDatabaseCredentials,
  workloadTestEnvironment, WORKLOAD_TEST_DATABASE,
} from "../../tests/helpers/workloadTestDb";

type Scope = "preflight" | "full";
type RegisteredTests = [mode: "unit" | "integration", suite: string, files: readonly string[]];
const foundation: RegisteredTests = ["unit", "foundation", [
  "features", "projectPolicy", "workloadFoundation", "workloadHarness", "workloadUnit02",
]];
const preflight: readonly RegisteredTests[] = [
  foundation,
  ["unit", "timeline", ["workloadTaskPlan", "workloadDependencies"]],
  ["integration", "timeline", [
    "workloadTimelineSchema", "workloadUnit04", "workloadMilestoneConstraints", "workloadTimelineAccess",
    "workloadUnit06", "workloadTimeline", "workloadUnit08",
  ]],
  ["unit", "portfolio", ["workloadPortfolio"]],
  ["integration", "portfolio", ["workloadPortfolio", "workloadUnit09"]],
  ["integration", "planning", ["workloadUnit07", "workloadUnit10"]],
  ["integration", "flow", ["workloadStageA"]],
];

export function stageATests(scope: Scope) {
  const files = scope === "full"
    ? [...preflight, ["integration", "flow", ["workloadUnit11"]] as RegisteredTests]
    : preflight;
  return files.flatMap(([mode, suite, names]) => names.map((name) => ({
    mode, suite, file: `tests/${name}${mode === "integration" ? ".integration" : ""}.test.ts`,
  })));
}

// Explicit business and Stage A storage boundary, including settings and user grants.
const sourceTables = [
  "User", "Account", "SalesTeam", "Project", "ProjectMember", "Task", "ProjectFile", "Meeting", "Notification",
  "Client", "Opportunity", "ExpectedEvent", "ReminderStep", "CrmSetting", "CrmTeamManager",
  "KpiPlan", "KpiTeamTarget", "KpiAccountTarget", "FinanceSheet", "CreativeArticle",
  "TaskTimelineGroup", "ProjectMilestone", "WorkCalendarVersion", "TaskDependency", "MilestoneTaskConstraint",
  "TimelineAudit", "TimelineTemplate", "TemplateGroup", "TemplateTask", "TemplateMilestone", "TemplateDependency",
] as const;
const script = fileURLToPath(import.meta.url);

async function databaseFingerprint(url: string) {
  const db = await createWorkloadTestDb(url);
  try {
    const snapshot: Record<string, { digest: string; rows: string }> = {};
    for (const table of sourceTables) {
      const [row] = await db.$queryRaw<{ digest: string; rows: string }[]>`
        SELECT md5(COALESCE(string_agg(to_jsonb(t)::text, E'\n' ORDER BY to_jsonb(t)::text), '')) AS digest,
               count(*)::text AS rows
        FROM ${Prisma.raw('"' + table + '"')} AS t
      `;
      snapshot[table] = row;
    }
    return snapshot;
  } finally {
    await db.$disconnect();
  }
}

function testCount(output: string) {
  const matches = [...output.matchAll(/^# tests (\d+)\s*$/gm)];
  const count = matches.reduce((sum, match) => sum + Number(match[1]), 0);
  if (!count || /^# (?:fail|skipped|cancelled|todo) [1-9]/m.test(output)) throw new Error("Required tests did not all run and pass");
  return count;
}

function sourceFingerprint() {
  const git = (args: string[]) => {
    const reply = spawnSync("git", args, { encoding: "utf8", windowsHide: true, timeout: 20_000 });
    if (reply.status !== 0) throw new Error("Unable to read the integration source baseline");
    return reply.stdout;
  };
  const head = git(["rev-parse", "HEAD"]).trim();
  const changed = [...new Set([
    ...git(["diff", "HEAD", "--name-only", "-z"]).split("\0"),
    ...git(["ls-files", "--others", "--exclude-standard", "-z"]).split("\0"),
  ])].filter(Boolean).sort();
  const hash = createHash("sha256").update(head);
  for (const path of changed) hash.update("\0" + path + "\0").update(existsSync(path) ? readFileSync(path) : "[deleted]");
  return { head, dirtySourceSha256: hash.digest("hex"), uiPin: "543ecdb50799cafd51931c342288eb7e51f8dfa3" };
}

function runScope(scope: Scope, url: string) {
  const evidenceDir = resolve(process.env.WORKLOAD_STAGE_A_EVIDENCE_DIR ?? join(".codex-tmp", "stage-a", scope));
  mkdirSync(evidenceDir, { recursive: true });
  const env: NodeJS.ProcessEnv = {
    ...workloadTestEnvironment(process.env, url),
    NODE_ENV: "production",
    TASKFLOW_TEST_DATABASE_URL: url,
    WORKLOAD_ENABLED: "true",
    WORKLOAD_PLANNING_ENABLED: "false",
    WORKLOAD_DATA_SOURCE: "db",
    CRM_ENABLED: "false",
    CREATIVE_ENABLED: "false",
    SESSION_SECRET: randomBytes(32).toString("hex"),
    NEXT_TELEMETRY_DISABLED: "1",
    WORKLOAD_STAGE_A_EVIDENCE_DIR: evidenceDir,
    WORKLOAD_PLAYWRIGHT_MODULE: process.env.WORKLOAD_PLAYWRIGHT_MODULE,
    WORKLOAD_CHROMIUM_EXECUTABLE: process.env.WORKLOAD_CHROMIUM_EXECUTABLE,
  };
  const results: { name: string; tests?: number }[] = [];
  function run(name: string, command: string, args: string[], timeout: number, tap = false) {
    const child = spawnSync(command, args, { env, windowsHide: true, encoding: "utf8", timeout, maxBuffer: 12_000_000 });
    const output = redactWorkloadDatabaseCredentials(child.stdout + "\n" + child.stderr, url);
    writeFileSync(join(evidenceDir, name + ".log"), output);
    if (child.error || child.status !== 0) throw new Error(name + " failed. See " + join(evidenceDir, name + ".log"));
    const tests = tap ? testCount(output) : undefined;
    results.push({ name, tests });
    console.log(`PASS ${name}${tests ? ` (${tests} tests)` : ""}`);
    return child.stdout;
  }
  const node = (name: string, args: string[], timeout = 80_000, tap = false) => run(name, process.execPath, args, timeout, tap);
  const fingerprint = (name: string) => JSON.parse(node(name, ["--import", "tsx", script, "--fingerprint"]));
  const startedAt = new Date().toISOString();
  const before = fingerprint("database-before");
  let failure: string | undefined;
  try {
    node("prisma-status", ["--import", "tsx", "scripts/workload/test-db.mts", "status"], 120_000);
    for (const item of stageATests(scope)) {
      const fileName = item.file.split("/").at(-1)!;
      node(fileName, ["--import", "tsx", "scripts/workload/test.mts", item.mode, "--suite", item.suite, "--file", item.file], 80_000, true);
    }
    node("legacy-unit", ["--import", "tsx", "--test", "--test-reporter=tap",
      "tests/workOwner.test.ts", "tests/taskTimeRange.test.ts", "tests/kpi.test.ts",
      "tests/crmReminders.test.ts", "tests/crmReminderJob.test.ts"], 120_000, true);
    node("legacy-integration", ["--import", "tsx", "--test", "--test-reporter=tap", "--test-concurrency=1",
      "tests/crmKpiInvariant.integration.test.ts", "tests/crmTaskAccess.integration.test.ts", "tests/crmReminders.integration.test.ts"], 120_000, true);
    node("typescript", ["node_modules/typescript/bin/tsc", "--noEmit", "--incremental", "false"], 180_000);
    node("eslint", ["node_modules/eslint/bin/eslint.js", "--max-warnings=0",
      "app/workload", "app/actions/workloadTimeline.ts", "app/actions/tasks.ts", "app/projects/[id]/page.tsx",
      "components/workload", "components/Board.tsx", "components/TaskWorkspaceModal.tsx", "components/Sidebar.tsx", "components/HubTabs.tsx",
      "lib/workload", "lib/features.ts", "lib/types.ts", "lib/navigation.ts",
      "scripts/workload/verify-stage-a.mts", "scripts/workload/stage-a-browser.mts", "scripts/workload/timeline-smoke.mts",
      "tests/workloadStageA.integration.test.ts", ...(scope === "full" ? ["tests/workloadUnit11.integration.test.ts"] : [])], 120_000);
    const npm = join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
    if (existsSync(npm)) node("build-app", [npm, "run", "build:app"], 360_000);
    else if (process.platform === "win32") run("build-app", "cmd.exe", ["/d", "/c", "npm.cmd run build:app"], 360_000);
    else run("build-app", "npm", ["run", "build:app"], 360_000);
    node("timeline-browser", ["--import", "tsx", "scripts/workload/timeline-smoke.mts", "--reuse-build"], 160_000);
    node("portfolio-browser", ["--import", "tsx", "scripts/workload/stage-a-browser.mts", "--reuse-build"], 160_000);
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  }
  const after = fingerprint("database-after");
  const changes = sourceTables.filter((table) => JSON.stringify(before[table]) !== JSON.stringify(after[table]));
  if (changes.length) failure = (failure ? failure + ". " : "") + "Nonfixture data changed: " + changes.join(", ");
  const report = {
    scope, status: failure ? "failed" : scope === "full" ? "technical_pass" : "preflight_pass",
    userAcceptance: "pending", production: "not_deployed",
    startedAt, finishedAt: new Date().toISOString(), database: WORKLOAD_TEST_DATABASE,
    source: sourceFingerprint(), workloadPlanningEnabled: false, fingerprintEqual: changes.length === 0, changes,
    testCount: results.reduce((sum, result) => sum + (result.tests ?? 0), 0), results, failure,
  };
  const path = join(evidenceDir, "report.json");
  writeFileSync(path, JSON.stringify(report, null, 2) + "\n");
  if (failure) throw new Error(failure);
  console.log(`${report.status} (${report.testCount} tests). ${path}`);
}

if (process.argv[1] && resolve(process.argv[1]) === script) {
  try {
    const url = assertWorkloadTestDatabaseUrl(process.env.WORKLOAD_TEST_DATABASE_URL);
    const [, , flag, scope] = process.argv;
    if (flag === "--fingerprint" && process.argv.length === 3) {
      console.log(JSON.stringify(await databaseFingerprint(url)));
    } else if (flag === "--scope" && (scope === "preflight" || scope === "full") && process.argv.length === 4) {
      runScope(scope, url);
    } else {
      throw new Error("Usage: verify-stage-a.mts --scope preflight|full");
    }
  } catch (error) {
    console.error(redactWorkloadDatabaseCredentials(error instanceof Error ? error.message : String(error)));
    process.exitCode = 1;
  }
}
