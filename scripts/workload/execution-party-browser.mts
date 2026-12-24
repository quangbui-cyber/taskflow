import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import bcrypt from "bcryptjs";
import { addDays, todayVN } from "../../lib/workload/timelineDates";
import { withWorkloadSupportFixture } from "../../tests/helpers/workloadSupportFixture";
import { assertWorkloadDatabaseIdentity, assertWorkloadTestDatabaseUrl, redactWorkloadDatabaseCredentials, workloadTestEnvironment } from "../../tests/helpers/workloadTestDb";

const url = assertWorkloadTestDatabaseUrl(process.env.WORKLOAD_TEST_DATABASE_URL);
const { chromium } = await import(pathToFileURL(resolve(
  process.env.WORKLOAD_PLAYWRIGHT_MODULE ?? ".codex-tmp/wl-browser-tools/node_modules/playwright/index.mjs",
)).href);
const dir = resolve(".codex-tmp", "wl45-browser");
await mkdir(dir, { recursive: true });
const log = createWriteStream(join(dir, "next.log"));
const secret = randomBytes(32).toString("hex");
const servers: ReturnType<typeof spawn>[] = [];

function next(args: string[], planning: boolean) {
  const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", ...args], {
    env: {
      ...workloadTestEnvironment(process.env, url), NODE_ENV: "production",
      WORKLOAD_ENABLED: "true", WORKLOAD_PLANNING_ENABLED: String(planning), CRM_ENABLED: "true",
      CREATIVE_ENABLED: "false", SESSION_SECRET: secret, NEXT_TELEMETRY_DISABLED: "1",
    },
    windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
  });
  for (const output of [child.stdout, child.stderr]) {
    output?.setEncoding("utf8").on("data", (chunk: string) => log.write(redactWorkloadDatabaseCredentials(chunk, url)));
  }
  return child;
}

async function listen(planning: boolean) {
  const probe = createServer();
  await new Promise<void>((done, reject) => probe.once("error", reject).listen(0, "127.0.0.1", done));
  const address = probe.address();
  assert.ok(address && typeof address !== "string");
  await new Promise<void>((done) => probe.close(() => done()));
  const base = "http://127.0.0.1:" + address.port;
  const server = next(["start", "--hostname", "127.0.0.1", "--port", String(address.port)], planning);
  servers.push(server);
  for (let i = 0; i < 80; i++) {
    if (await fetch(base + "/login").then((response) => response.ok, () => false)) return base;
    if (server.exitCode !== null) break;
    await delay(250);
  }
  throw new Error("Local Next.js server failed to start");
}

function stopServers() {
  for (const server of servers) {
    if (!server.pid || server.exitCode !== null) continue;
    if (process.platform === "win32") {
      try { execFileSync("taskkill.exe", ["/PID", String(server.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }); }
      catch { server.kill(); }
    } else server.kill();
  }
}

try {
  if (!process.argv.includes("--reuse-build")) {
    const build = next(["build", "--webpack"], true);
    const status = await new Promise<number | null>((done, reject) => {
      build.once("error", reject);
      build.once("close", done);
    });
    assert.equal(status, 0, "Production build failed. See wl45-browser/next.log.");
  }

  await withWorkloadSupportFixture(async (f) => {
    const [supplier, internal] = f.tasks;
    const password = randomBytes(24).toString("hex");
    const passwordHash = await bcrypt.hash(password, 10);
    const today = todayVN();
    const date = (on: string) => new Date(on + "T00:00:00Z");
    const privateName = "WL45 Nội bộ " + randomUUID().slice(0, 8);
    const title = "WL45 Công việc nhà cung cấp";
    const internalTitle = "WL45 Công việc công ty";
    const deadline = date(addDays(today, -1));
    await f.db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      await tx.user.updateMany({ where: { id: { in: [f.admin, f.lead, f.reviewer] } }, data: { passwordHash } });
      await tx.project.update({ where: { id: f.projectId }, data: { name: "WL45 Dự án trình duyệt", status: "ON_PROCESS" } });
      await tx.task.update({ where: { id: supplier.id }, data: { title, executionParty: "SUPPLIER", externalPartyName: privateName,
        status: "WAITING_APPROVAL", reviewStartedAt: date(today), reviewCycleId: randomUUID(),
        plannedStartOn: date(today), plannedEndOn: date(addDays(today, 3)), dueDate: deadline } });
      await tx.task.update({ where: { id: internal.id }, data: { title: internalTitle, status: "CHANGES_REQUESTED",
        reviewStartedAt: date(today), reviewCycleId: randomUUID(), plannedStartOn: date(today), plannedEndOn: date(addDays(today, 2)) } });
    });
    const errors: string[] = [];
    const checked: string[] = [];
    const path = "/projects/" + f.projectId;
    const browser = await chromium.launch({
      executablePath: process.env.WORKLOAD_CHROMIUM_EXECUTABLE ?? (process.platform === "win32"
        ? join(homedir(), "AppData/Local/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-win64/chrome-headless-shell.exe")
        : undefined),
      headless: true,
    });
    try {
      const on = await listen(true);
      const login = async (base: string, userId: string, width: number) => {
        const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 }, reducedMotion: "reduce" });
        const page = await context.newPage();
        page.on("pageerror", (error: Error) => errors.push(error.message));
        const response = await page.goto(base + "/login");
        assert.ok(response?.ok());
        await page.locator("#email").fill(userId + "@test.invalid");
        await page.locator("#password").fill(password);
        await page.locator('form button[type="submit"]').click();
        await page.waitForURL((location: URL) => location.pathname !== "/login");
        return { context, page };
      };
      for (const width of [1280, 390]) {
        const { context, page } = await login(on, f.lead, width);
        await page.goto(on + path + "?view=gantt", { waitUntil: "networkidle" });
        await page.getByText("Bên", { exact: true }).waitFor();
        const bar = page.locator("#bar-" + supplier.id);
        assert.equal(await bar.getAttribute("data-execution-party"), "SUPPLIER");
        assert.equal(await bar.evaluate((node: HTMLElement) => getComputedStyle(node).borderTopStyle), "solid");
        assert.equal(await bar.evaluate((node: HTMLElement) => getComputedStyle(node).backgroundColor), "rgba(0, 0, 0, 0)");
        const row = page.getByRole("button", { name: title, exact: true });
        assert.ok(await row.locator("..").locator("..").getByText("Nhà cung cấp", { exact: true }).count());
        if (width === 1280) assert.ok(await row.locator("..").locator("..").locator(".text-red-700").count());
        assert.equal(await page.getByText(privateName, { exact: true }).count(), 0);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        await page.screenshot({ path: join(dir, "gantt-" + width + ".png") });
        await row.click();
        const dialog = page.getByRole("dialog");
        await dialog.getByText(privateName, { exact: true }).waitFor();
        assert.equal(new URL(page.url()).searchParams.get("task"), supplier.id);
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });

        await page.goto(on + path + "?view=kanban&task=" + supplier.id, { waitUntil: "networkidle" });
        await dialog.getByText(privateName, { exact: true }).waitFor();
        await dialog.getByRole("button", { name: "Đóng", exact: true }).click();
        const filter = page.getByRole("combobox", { name: "Bên thực hiện" });
        await filter.selectOption("SUPPLIER");
        assert.equal(await page.getByText(internalTitle, { exact: true }).count(), 0);
        const taskCard = page.getByText(title, { exact: true });
        assert.ok(await taskCard.count());
        if (width === 390) {
          const box = await taskCard.boundingBox();
          assert.ok(box && box.x >= 0 && box.x < width && box.x + box.width <= width + 1);
        }
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        await page.screenshot({ path: join(dir, "kanban-" + width + ".png") });
        await filter.selectOption("CLIENT");
        await page.getByText("Không có công việc phù hợp.", { exact: true }).waitFor();

        await page.goto(on + "/tasks?view=mine", { waitUntil: "networkidle" });
        await page.getByRole("combobox", { name: "Bên thực hiện" }).selectOption("SUPPLIER");
        await page.getByRole("button", { name: "Lọc", exact: true }).click();
        await page.waitForURL((location: URL) => location.searchParams.get("party") === "SUPPLIER");
        const link = page.getByRole("link", { name: new RegExp(title) });
        assert.equal(new URL(await link.getAttribute("href") ?? "", on).searchParams.get("task"), supplier.id);
        assert.equal(await page.getByText(internalTitle, { exact: true }).count(), 0);
        assert.equal(await page.getByText(privateName, { exact: true }).count(), 0);
        const viewport = await page.evaluate(() => ({ rendered: document.documentElement.scrollWidth, width: innerWidth }));
        assert.ok(viewport.rendered <= viewport.width + 1, JSON.stringify(viewport));
        checked.push("Gantt, Kanban, danh sách và deep link " + width);
        await context.close();
      }

      const observer = await login(on, f.reviewer, 390);
      await observer.page.goto(on + "/workload", { waitUntil: "networkidle" });
      assert.equal(await observer.page.getByText(privateName, { exact: true }).count(), 0);
      const denied = await observer.page.goto(on + path + "?view=gantt&task=" + supplier.id, { waitUntil: "networkidle" });
      assert.ok(denied?.status() === 404 || await observer.page.getByRole("dialog").count() === 0);
      assert.equal(await observer.page.getByText(privateName, { exact: true }).count(), 0);
      await observer.context.close();
      const admin = await login(on, f.admin, 1280);
      const crm = await admin.page.goto(on + "/crm", { waitUntil: "networkidle" });
      assert.ok(crm?.ok());
      assert.equal(await admin.page.getByText(privateName, { exact: true }).count(), 0);
      await admin.context.close();

      const off = await listen(false);
      const offBrowser = await login(off, f.lead, 390);
      await offBrowser.page.goto(off + path + "?view=kanban&task=" + supplier.id, { waitUntil: "networkidle" });
      await offBrowser.page.getByRole("dialog").getByText(privateName, { exact: true }).waitFor();
      await offBrowser.page.getByRole("dialog").getByText("Chờ duyệt", { exact: true }).first().waitFor();
      assert.equal(await offBrowser.page.locator('a[href="/workload/balance"]').count(), 0);
      await offBrowser.page.screenshot({ path: join(dir, "flag-off-390.png") });
      await offBrowser.page.getByRole("textbox", { name: "Mô tả", exact: true }).fill("WL45 native edit while planning is off");
      await offBrowser.page.getByRole("button", { name: "Lưu thay đổi", exact: true }).click();
      await offBrowser.page.getByRole("dialog").waitFor({ state: "hidden" });
      await offBrowser.page.goto(off + "/workload", { waitUntil: "networkidle" });
      assert.ok(await offBrowser.page.locator('a[href="/workload/schedule"]').count());
      assert.equal(await offBrowser.page.locator('a[href="/workload/balance"]').count(), 0);
      await offBrowser.context.close();

      const persisted = await f.db.task.findUniqueOrThrow({ where: { id: supplier.id } });
      assert.equal(persisted.executionParty, "SUPPLIER");
      assert.equal(persisted.assigneeId, f.lead);
      assert.equal(persisted.dueDate?.toISOString(), deadline.toISOString());
      assert.equal(persisted.status, "WAITING_APPROVAL");
      assert.equal(persisted.description, "WL45 native edit while planning is off");
      assert.deepEqual(errors, []);
      checked.push("flag tắt, quyền nguồn, tên phía ngoài và dữ liệu Task");
      await writeFile(join(dir, "report.json"), JSON.stringify({ passed: true, checked, errors }, null, 2));
      console.log(JSON.stringify({ passed: true, checked }));
    } finally {
      await browser.close();
      stopServers();
    }
  });
} finally {
  stopServers();
  log.end();
}
