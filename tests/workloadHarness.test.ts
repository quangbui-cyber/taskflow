import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import {
  assertWorkloadTestDatabaseUrl,
  redactWorkloadDatabaseCredentials,
  workloadTestEnvironment,
  WORKLOAD_TEST_DATABASE,
} from "./helpers/workloadTestDb";
import { runRequiredWorkloadTest } from "../scripts/workload/test.mjs";

const marker = "db-secret-must-remain-private";
const localUrl = `postgresql://test:${marker}@127.0.0.1:55439/${WORKLOAD_TEST_DATABASE}`;

const tsxLoader = pathToFileURL(createRequire(resolve("package.json")).resolve("tsx")).href;

function runCli(script: string, args: string[], env = workloadTestEnvironment(process.env), cwd = process.cwd()) {
  const child = spawnSync(process.execPath, ["--import", tsxLoader, resolve(script), ...args], {
    cwd,
    env,
    encoding: "utf8",
    timeout: 15_000,
    windowsHide: true,
  });
  assert.ifError(child.error);
  return { status: child.status, output: child.stdout + child.stderr };
}

test("the database URL accepts only loopback PostgreSQL with the exact Workload database name", () => {
  assert.equal(assertWorkloadTestDatabaseUrl(localUrl), localUrl);
  assert.equal(assertWorkloadTestDatabaseUrl(localUrl.replace("127.0.0.1", "[::1]")).includes("[::1]"), true);
  for (const target of [
    localUrl.replace("127.0.0.1", "db.example.invalid"),
    localUrl.replace(WORKLOAD_TEST_DATABASE, "taskflow"),
    localUrl.replace(WORKLOAD_TEST_DATABASE, "taskflow_crm_test"),
    localUrl + "_backup",
    localUrl + "/",
    localUrl + "?host=db.example.invalid",
    localUrl + "?schema=public&schema=other",
    localUrl.replace("postgresql:", "https:"),
    "not a URL",
  ]) {
    assert.throws(() => assertWorkloadTestDatabaseUrl(target), /loopback PostgreSQL/);
  }
  assert.throws(() => assertWorkloadTestDatabaseUrl(undefined), /WORKLOAD_TEST_DATABASE_URL is required/);
});

test("database CLI rejects CRM, CostFlow, fake database names and remote URLs before connecting", () => {
  for (const target of [
    localUrl.replace(WORKLOAD_TEST_DATABASE, "taskflow"),
    localUrl.replace(WORKLOAD_TEST_DATABASE, "taskflow_crm_test"),
    localUrl + "_fake",
    localUrl.replace("127.0.0.1", "db.example.invalid"),
  ]) {
    const env = { ...workloadTestEnvironment(process.env), WORKLOAD_TEST_DATABASE_URL: target };
    const result = runCli("scripts/workload/test-db.mts", ["verify"], env);
    assert.equal(result.status, 1);
    assert.match(result.output, /require a loopback PostgreSQL URL/);
    assert.doesNotMatch(result.output, new RegExp(marker));
  }
});

test("child environment passes the verified database and strips inherited external credentials", () => {
  const parent = {
    NODE_ENV: "production" as const,
    DATABASE_URL: "original-database",
    TASKFLOW_TEST_DATABASE_URL: "original-test-database",
    SMTP_USER: "private",
    SMTP_APP_PASSWORD: "private",
    GOOGLE_CHAT_SERVICE_ACCOUNT: "private",
    NODE_OPTIONS: "--require untrusted-module",
    Path: "system-bin",
  };
  assert.deepEqual(workloadTestEnvironment(parent), {
    NODE_ENV: "test", TZ: "Asia/Ho_Chi_Minh", Path: "system-bin",
  });
  assert.deepEqual(workloadTestEnvironment(parent, localUrl), {
    NODE_ENV: "test", TZ: "Asia/Ho_Chi_Minh", Path: "system-bin",
    WORKLOAD_TEST_DATABASE_URL: localUrl, DATABASE_URL: localUrl,
  });
  assert.equal(redactWorkloadDatabaseCredentials(`URL=${localUrl} password=${marker}`, localUrl).includes(marker), false);
});

test("CLI fails for unknown suites, unregistered files, missing DB config, and an empty mode", () => {
  const entry = "scripts/workload/test.mts";
  const cases = [
    { args: ["unit", "--suite", "unknown"], error: /Usage:/ },
    { args: ["unit", "--suite", "foundation", "--file", "tests/unregistered.test.ts"], error: /not registered/ },
    { args: ["integration", "--suite", "worker", "--file", "tests/workloadWorker.integration.test.ts"], error: /WORKLOAD_TEST_DATABASE_URL is required/ },
    { args: ["integration", "--suite", "foundation"], error: /no required test files/ },
  ];
  for (const { args, error } of cases) {
    const result = runCli(entry, args);
    assert.equal(result.status, 1);
    assert.match(result.output, error);
  }
});

test("a registered test missing from the checkout fails the runner", async () => {
  const dir = await mkdtemp(join(tmpdir(), "workload-missing-test-"));
  try {
    const result = runCli("scripts/workload/test.mts",
      ["unit", "--suite", "timeline", "--file", "tests/workloadTaskPlan.test.ts"],
      workloadTestEnvironment(process.env), dir);
    assert.equal(result.status, 1);
    assert.match(result.output, /required work.*file is missing/i);
  } finally {
    await rmdir(dir);
  }
});

test("the required-file runner rejects zero tests, a partial skip, and a todo", async () => {
  const dir = await mkdtemp(join(tmpdir(), "workload-harness-"));
  const fixture = join(dir, "runner.test.mjs");
  try {
    for (const script of [
      "export {};",
      "test('passing', () => {}); test.skip('skipped');",
      "test('passing', () => {}); test.todo('planned');",
    ]) {
      await writeFile(fixture, `import test from "node:test";\n${script}\n`, "utf8");
      assert.throws(() => runRequiredWorkloadTest(fixture, "unit"), /at least one test with zero skips or todos/);
    }

    await writeFile(fixture, "import test from 'node:test'; test('passing', () => {});", "utf8");
    assert.match(runRequiredWorkloadTest(fixture, "unit"), /# pass 1\b/);
  } finally {
    await unlink(fixture);
    await rmdir(dir);
  }
});
