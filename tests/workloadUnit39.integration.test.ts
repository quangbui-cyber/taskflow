import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { requiredWorkloadFiles } from "../scripts/workload/verify.mjs";
import { workloadTestEnvironment } from "./helpers/workloadTestDb";

const execute = promisify(execFile);
const command = (args: string[], env = workloadTestEnvironment(process.env)) => execute(process.execPath, [
  "--import", "tsx", ...args,
], { env, timeout: 25_000, windowsHide: true });
const errorText = (error: unknown) => (error as { stderr?: string }).stderr ?? "";
const preflight = (scope: "core" | "full", fixture: string) => command(["--input-type=module", "--eval", `
  import { verifyWorkloadFiles } from "./scripts/workload/verify.mts";
  console.log((await verifyWorkloadFiles(${JSON.stringify(scope)}, ${JSON.stringify(fixture)})).length);
`]);

test("core accepts its exact wave-ordered file set and full rejects missing late units", async () => {
  const fixture = await mkdtemp(join(tmpdir(), "phase18-manifest-"));
  try {
    const core = requiredWorkloadFiles("core");
    const full = requiredWorkloadFiles("full");
    const index = (unit: number) => core.indexOf("tests/workloadUnit" + unit + ".integration.test.ts");
    assert.ok(index(24) < index(42) && index(42) < index(43) && index(43) < index(44));
    assert.ok(index(44) < index(45) && index(45) < index(25));
    assert.ok(core.some((file) => file.endsWith("workloadFlow.integration.test.ts")));
    assert.deepEqual(full.filter((file) => !core.includes(file)), [39, 40, 41].map((unit) =>
      "tests/workloadUnit" + unit + ".integration.test.ts"));
    await mkdir(join(fixture, "tests"));
    await Promise.all(core.map((file) => writeFile(join(fixture, file), "")));
    assert.equal(Number((await preflight("core", fixture)).stdout), core.length);

    for (const unit of [42, 43, 44, 45]) {
      const file = "tests/workloadUnit" + unit + ".integration.test.ts";
      await rm(join(fixture, file));
      await assert.rejects(preflight("core", fixture), (error) => errorText(error).includes(file));
      await writeFile(join(fixture, file), "");
    }
    for (const unit of [39, 40, 41]) {
      const file = "tests/workloadUnit" + unit + ".integration.test.ts";
      await assert.rejects(preflight("full", fixture), (error) => errorText(error).includes(file));
      await writeFile(join(fixture, file), "");
    }
    assert.equal(Number((await preflight("full", fixture)).stdout), full.length);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test("the required runner rejects skipped and empty files and verification rejects a different DB", async () => {
  const fixture = await mkdtemp(join(tmpdir(), "phase18-tap-"));
  try {
    const cases = {
      "skipped.test.cjs": 'require("node:test").skip("skip must fail the gate", () => {});',
      "empty.test.cjs": "",
      "executed.test.cjs": 'require("node:test")("actual case", () => {});',
    };
    for (const [file, source] of Object.entries(cases)) {
      const absolute = join(fixture, file);
      await writeFile(absolute, source);
      const child = command(["--input-type=module", "--eval", `
        import { runRequiredWorkloadTest } from "./scripts/workload/test.mts";
        console.log(runRequiredWorkloadTest(${JSON.stringify(absolute)}, "unit"));
      `]);
      if (file === "executed.test.cjs") assert.match((await child).stdout, /^# pass 1$/m);
      else await assert.rejects(child, (error) => errorText(error).includes("zero skips or todos"));
    }
    await assert.rejects(command(["scripts/workload/verify.mts", "--scope", "core"], {
      ...workloadTestEnvironment(process.env), WORKLOAD_TEST_DATABASE_URL: "postgresql://127.0.0.1/unapproved_target",
    }), (error) => errorText(error).includes("require a loopback PostgreSQL URL"));
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});
