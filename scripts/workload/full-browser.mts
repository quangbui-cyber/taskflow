import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import bcrypt from "bcryptjs";
import { planHandovers } from "../../lib/workload/handovers";
import { setGrant } from "../../lib/workload/settings";
import { withWorkloadSupportFixture } from "../../tests/helpers/workloadSupportFixture";
import { assertWorkloadDatabaseIdentity, assertWorkloadTestDatabaseUrl, redactWorkloadDatabaseCredentials,
  workloadTestEnvironment, WORKLOAD_TEST_DATABASE } from "../../tests/helpers/workloadTestDb";

const screens = [
  ["overview", "/workload"],
  ["schedule", "/workload/schedule"],
  ["balance", "/workload/balance"],
  ["levels", "/workload/levels"],
  ["settings", "/workload/settings"],
] as const;
const evidence = resolve(".codex-tmp/wl40-browser");
const secret = randomBytes(32).toString("hex");

async function stop(child: ChildProcess) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  if (process.platform === "win32") {
    try { execFileSync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }); }
    catch { child.kill(); }
  } else child.kill();
  await Promise.race([exited, delay(5_000).then(() => {
    if (child.exitCode === null && child.signalCode === null) throw new Error("Owned local process failed to exit");
  })]);
}

async function port() {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  assert.ok(address && typeof address !== "string");
  await new Promise<void>((done, reject) => probe.close((error) => error ? reject(error) : done()));
  return address.port;
}

async function main() {
  if (process.argv.length !== 2) throw new Error("Usage: build:app, then node --import tsx scripts/workload/full-browser.mts");
  const databaseUrl = assertWorkloadTestDatabaseUrl(process.env.WORKLOAD_TEST_DATABASE_URL);
  const playwright = resolve(process.env.WORKLOAD_PLAYWRIGHT_MODULE ?? ".codex-tmp/wl-browser-tools/node_modules/playwright/index.mjs");
  const { chromium } = await import(pathToFileURL(playwright).href);
  const children: ChildProcess[] = [];
  await mkdir(evidence, { recursive: true });
  const output = createWriteStream(join(evidence, "processes.log"), { flags: "w" });

  function launch(args: string[], workload: boolean) {
    const child = spawn(process.execPath, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: {
      ...workloadTestEnvironment(process.env, databaseUrl),
      NODE_ENV: "production", SESSION_SECRET: secret, CRON_SECRET: secret, CREATIVE_ENABLED: "false",
      CRM_ENABLED: "true", WORKLOAD_ENABLED: String(workload), WORKLOAD_PLANNING_ENABLED: "true", NEXT_TELEMETRY_DISABLED: "1",
    } });
    children.push(child);
    for (const stream of [child.stdout, child.stderr]) stream?.setEncoding("utf8").on("data", (chunk: string) => {
      output.write(redactWorkloadDatabaseCredentials(chunk, databaseUrl).replaceAll(secret, "[secret redacted]"));
    });
    return child;
  }

  async function listen(workload: boolean) {
    const localPort = await port();
    const base = "http://127.0.0.1:" + localPort;
    const server = launch(["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(localPort)], workload);
    for (let i = 0; i < 100 && server.exitCode === null; i++) {
      if (await fetch(base + "/login").then((response) => response.ok, () => false)) return base;
      await delay(250);
    }
    throw new Error("Owned Workload server did not start");
  }

  const errors: string[] = [];
  const checks: { page: string; width: number; screenshot: string; status: number; scrollWidth: number }[] = [];
  let workerResult: { applied: number; needsReview: number; unchangedAfterRetry: boolean } | undefined;
  try {
    await withWorkloadSupportFixture(async (f) => {
      await assertWorkloadDatabaseIdentity(f.db);
      const password = randomBytes(24).toString("hex");
      await f.db.user.update({ where: { id: f.admin }, data: { passwordHash: await bcrypt.hash(password, 10) } });
      const browser = await chromium.launch({ headless: true, executablePath: process.env.WORKLOAD_CHROMIUM_EXECUTABLE ??
        (process.platform === "win32" ? join(homedir(), "AppData/Local/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-win64/chrome-headless-shell.exe") : undefined) });
      try {
        const base = await listen(true);
        assert.equal((await fetch(base + "/api/cron/workload-handovers")).status, 401);
        const headers = { authorization: "Bearer " + secret };
        assert.equal((await fetch(base + "/api/cron/workload-handovers?now=2099-01-01", { headers })).status, 400);
        const cron = await fetch(base + "/api/cron/workload-handovers", { method: "POST", headers });
        assert.equal(cron.status, 200);
        assert.equal((await cron.json()).ok, true);

        async function login(origin: string, width: number) {
          const context = await browser.newContext({ viewport: { width, height: width < 500 ? 844 : 900 }, reducedMotion: "reduce" });
          const page = await context.newPage();
          page.on("pageerror", (error: Error) => errors.push(error.message));
          page.on("console", (message: { type(): string; text(): string }) => {
            if (message.type() === "error") errors.push(message.text());
          });
          assert.ok((await page.goto(origin + "/login"))?.ok());
          await page.locator("#email").fill(f.admin + "@test.invalid");
          await page.locator("#password").fill(password);
          await page.locator('form button[type="submit"]').click();
          await page.waitForURL((url: URL) => url.pathname !== "/login");
          return { context, page };
        }

        for (const width of [1280, 390]) {
          const { context, page } = await login(base, width);
          try {
            for (const [name, route] of screens) {
              const response = await page.goto(base + route, { waitUntil: "networkidle" });
              assert.ok(response?.ok(), route);
              await page.getByRole("heading", { name: "Điều phối", exact: true }).waitFor();
              const nav = page.getByRole("navigation", { name: "Màn Điều phối" });
              assert.deepEqual(await nav.getByRole("link").allTextContents(), ["Tổng quan", "Lịch dự án", "Cân tải", "Nhu cầu theo cấp", "Cấu hình"]);
              assert.equal(await page.getByText(/Chưa tải được (tổng quan|lịch|dữ liệu)/).count(), 0, route);
              const scrollWidth: number = await page.evaluate(() => document.documentElement.scrollWidth);
              assert.ok(scrollWidth <= width + 1, route + " overflow at " + width + " px: " + scrollWidth);
              const screenshot = name + "-" + width + ".png";
              await page.screenshot({ path: join(evidence, screenshot) });
              checks.push({ page: route, width, screenshot, status: response.status(), scrollWidth });
            }
          } finally {
            await context.close();
          }
        }

        const inactive = await listen(false);
        const off = await login(inactive, 390);
        try {
          assert.equal((await off.context.request.get(inactive + "/workload")).status(), 404);
          assert.equal(await off.page.locator('a[href="/workload"]').count(), 0);
          const native = await off.page.goto(inactive + "/projects/" + f.projectId + "?view=kanban&task=" + f.tasks[0].id);
          assert.equal(native?.status(), 200);
          await off.page.getByRole("dialog").waitFor();
        } finally {
          await off.context.close();
        }

        const grant = { kind: "PROGRAM_COORDINATOR" as const, scopeId: f.programId, userId: f.lead, granted: true,
          expectedGranted: false, requestKey: randomUUID() };
        assert.ok((await setGrant(f.db, { id: f.admin }, grant)).ok);
        const receipts = [];
        for (const [i, approver] of [f.admin, f.lead].entries()) {
          const task = f.tasks[i];
          const program = await f.db.workloadProgram.findUniqueOrThrow({ where: { id: f.programId } });
          const receipt = await planHandovers(f.db, { id: approver }, {
            programId: f.programId, expectedProgramVersion: program.version, requestKey: randomUUID(), effectiveOn: f.effectiveOn,
            toUserId: f.helper, tasks: [{ id: task.id, planningVersion: task.planningVersion, updatedAt: task.updatedAt.toISOString() }],
          });
          assert.ok(receipt.ok);
          const [intent] = receipt.value.outcomes;
          assert.equal(intent.status, "PLANNED");
          receipts.push(intent.intentId);
        }
        assert.ok((await setGrant(f.db, { id: f.admin }, { ...grant, granted: false, expectedGranted: true, requestKey: randomUUID() })).ok);
        const worker = launch(["--import", "tsx", "scripts/workload/worker.mts", "--poll-ms", "1000",
          "--test-clock", f.effectiveOn + "T00:00:00+07:00"], true);
        try {
          for (let i = 0; i < 100 && worker.exitCode === null; i++) {
            const states = await f.db.handoverIntent.count({ where: { id: { in: receipts }, status: { in: ["APPLIED", "NEEDS_REVIEW"] } } });
            if (states === 2) break;
            await delay(150);
          }
          const [applied, review] = await Promise.all(receipts.map((id) => f.db.handoverIntent.findUniqueOrThrow({ where: { id } })));
          assert.equal(applied.status, "APPLIED");
          assert.equal(review.status, "NEEDS_REVIEW");
          const beforeRetry = await f.db.task.findUniqueOrThrow({ where: { id: f.tasks[0].id } });
          assert.equal(beforeRetry.assigneeId, f.helper);
          assert.deepEqual(await f.db.task.findUniqueOrThrow({ where: { id: f.tasks[1].id } }), f.tasks[1]);
          const audit = await f.db.workloadAudit.findFirstOrThrow({ where: { entityId: review.id, kind: "HANDOVER_NEEDS_REVIEW" } });
          assert.deepEqual(audit.after, { status: "NEEDS_REVIEW", reason: "APPROVER_REVOKED" });
          await delay(1_300);
          assert.deepEqual(await f.db.task.findUniqueOrThrow({ where: { id: f.tasks[0].id } }), beforeRetry);
          assert.equal(await f.db.workloadAudit.count({ where: { entityId: applied.id, kind: "HANDOVER_APPLIED" } }), 1);
          workerResult = { applied: 1, needsReview: 1, unchangedAfterRetry: true };
        } finally {
          await stop(worker);
        }
      } finally {
        await browser.close();
      }
    });
    assert.deepEqual(errors, []);
    const result = { passed: true, database: WORKLOAD_TEST_DATABASE, checks, errors, masterFlagOff: true,
      cron: { unauthorized: 401, fakeClock: 400, authorized: 200 }, worker: workerResult };
    await writeFile(join(evidence, "report.json"), JSON.stringify(result, null, 2) + "\n");
    console.log("Workload Chromium: " + checks.length + " route/viewports, flags, cron and polling worker passed");
  } finally {
    try {
      for (const child of children.reverse()) await stop(child);
    } finally {
      await new Promise<void>((done) => output.end(done));
    }
  }
}

void main().catch((error: unknown) => {
  console.error(redactWorkloadDatabaseCredentials(error instanceof Error ? error.stack ?? error.message : "Browser check failed",
    process.env.WORKLOAD_TEST_DATABASE_URL));
  process.exitCode = 1;
});
