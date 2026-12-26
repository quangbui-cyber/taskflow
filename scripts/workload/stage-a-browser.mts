import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { createWriteStream, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import bcrypt from "bcryptjs";
import { addDays, formatDayMonth, todayVN } from "../../lib/workload/timelineDates";
import { assertWorkloadDatabaseIdentity, assertWorkloadTestDatabaseUrl, createWorkloadTestDb, redactWorkloadDatabaseCredentials, workloadTestEnvironment } from "../../tests/helpers/workloadTestDb";

const modulePath = process.env.WORKLOAD_PLAYWRIGHT_MODULE ?? ".codex-tmp/wl-browser-tools/node_modules/playwright/index.mjs";
const { chromium } = await import(pathToFileURL(resolve(modulePath)).href);
const evidenceDir = process.env.WORKLOAD_STAGE_A_EVIDENCE_DIR ?? ".codex-tmp/stage-a";
mkdirSync(evidenceDir, { recursive: true });
const url = assertWorkloadTestDatabaseUrl(process.env.WORKLOAD_TEST_DATABASE_URL);
const db = await createWorkloadTestDb(url);
const log = createWriteStream(evidenceDir + "/portfolio-next.log");
const adminId = randomUUID();
const memberId = randomUUID();
const outsiderId = randomUUID();
const accountDirectorId = randomUUID();
const teamId = randomUUID();
const crmClientId = randomUUID();
const crmOpportunityId = randomUUID();
const crmName = "WL11 Restricted CRM " + crmOpportunityId;
const activeId = randomUUID();
const eventOnlyId = randomUUID();
const otherId = randomUUID();
const backlogId = randomUUID();
const ids = [activeId, eventOnlyId, otherId, backlogId];
const users = [adminId, memberId, outsiderId, accountDirectorId];
const loginEmail = (id: string) => "wl11-" + id + "@test.invalid";
const password = randomBytes(24).toString("hex");
const secret = randomBytes(32).toString("hex");
const today = todayVN();
const day = (offset: number) => new Date(addDays(today, offset) + "T00:00:00Z");
const query = "WL11 " + activeId.slice(0, 8);
const active = query + " Launch";
const eventOnly = query + " Event only";
const other = query + " Pending";
const backlog = query + " Backlog";
const privateName = "Internal milestone " + randomUUID();
const applicant = "WL11 Assigned User";
const servers: ReturnType<typeof spawn>[] = [];
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;

function next(args: string[], enabled: boolean) {
  const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", ...args], {
    windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...workloadTestEnvironment(process.env, url), NODE_ENV: "production", WORKLOAD_ENABLED: String(enabled),
      WORKLOAD_PLANNING_ENABLED: "false", CRM_ENABLED: "true", CREATIVE_ENABLED: "false",
      SESSION_SECRET: secret, NEXT_TELEMETRY_DISABLED: "1",
    },
  });
  for (const stream of [child.stdout, child.stderr]) {
    stream?.setEncoding("utf8").on("data", (chunk: string) => log.write(redactWorkloadDatabaseCredentials(chunk, url)));
  }
  return child;
}

async function start(enabled: boolean) {
  const probe = createServer();
  await new Promise<void>((done, reject) => probe.once("error", reject).listen(0, "127.0.0.1", done));
  const address = probe.address();
  assert.ok(address && typeof address !== "string");
  await new Promise<void>((done, reject) => probe.close((error) => error ? reject(error) : done()));
  const base = "http://127.0.0.1:" + address.port;
  const server = next(["start", "--hostname", "127.0.0.1", "--port", String(address.port)], enabled);
  servers.push(server);
  for (let i = 0; i < 80; i++) {
    assert.equal(server.exitCode, null, "Next start failed");
    if (await fetch(base + "/login").then((response) => response.ok, () => false)) return base;
    await delay(250);
  }
  throw new Error("Local fixture server did not start");
}

try {
  if (!process.argv.includes("--reuse-build")) {
    console.log("Building the local Stage A app");
    const build = next(["build", "--webpack"], true);
    const built = await new Promise<number | null>((done, reject) => {
      build.once("close", done);
      build.once("error", reject);
    });
    assert.equal(built, 0, "See the Stage A portfolio log for build details");
  }

  await db.$transaction(async (tx) => {
    await assertWorkloadDatabaseIdentity(tx);
    const passwordHash = await bcrypt.hash(password, 10);
    await tx.user.createMany({ data: [
      { id: adminId, email: loginEmail(adminId), name: applicant, role: "ADMIN", passwordHash },
      { id: memberId, email: loginEmail(memberId), name: "WL11 Native Member", role: "USER", passwordHash },
      { id: outsiderId, email: loginEmail(outsiderId), name: "WL11 Outsider", role: "USER", passwordHash },
      { id: accountDirectorId, email: loginEmail(accountDirectorId), name: "WL11 Account Director", role: "ACCOUNT", passwordHash },
    ] });
    await tx.salesTeam.create({ data: { id: teamId, name: "WL11 AD Team " + teamId } });
    const account = await tx.account.create({ data: { name: "WL11 Account Director", teamId, userId: accountDirectorId } });
    await tx.salesTeam.update({ where: { id: teamId }, data: { leaderId: account.id } });
    await tx.client.create({ data: { id: crmClientId, name: "WL11 client " + crmClientId, responsibleTeamId: teamId } });
    await tx.opportunity.create({ data: {
      id: crmOpportunityId, clientId: crmClientId, name: crmName, responsibleTeamId: teamId,
      budgetMin: 781348921, expectedYear: Number(today.slice(0, 4)), source: "MANUAL", demandSignal: "CONFIRMED", stage: "BIDDING", programTypeCode: "OTHER",
    } });
    await tx.project.createMany({ data: [
      { id: activeId, name: active, status: "ON_PROCESS", executionStartAt: day(7) },
      { id: eventOnlyId, name: eventOnly, status: "ON_PROCESS" },
      { id: otherId, name: other, status: "PENDING", executionStartAt: day(-2) },
      { id: backlogId, name: backlog, status: "ON_PROCESS" },
    ].map((project) => ({ ...project, ownerId: adminId, category: "INTERNAL" as const, responsibleTeamId: teamId })) });
    await tx.projectMember.create({ data: { projectId: activeId, userId: memberId } });
    await tx.projectMilestone.createMany({ data: [
      { projectId: activeId, title: privateName, onDate: day(2), isEventDay: true },
      { projectId: eventOnlyId, title: "WL11 Public event", onDate: day(0), isEventDay: true },
    ] });
    await tx.task.createMany({ data: [
      { projectId: activeId, title: "WL11 planned task", assigneeId: adminId, plannedStartOn: day(-1), plannedEndOn: day(2), dueDate: day(-1) },
      { projectId: otherId, title: "WL11 pending task", assigneeId: adminId, plannedStartOn: day(0), plannedEndOn: day(0) },
      { projectId: backlogId, title: "WL11 unassigned task" },
    ].map((task) => ({ ...task, creatorId: adminId })) });
  });

  const base = await start(true);
  const params = "?q=" + encodeURIComponent(query);
  const chromiumPath = process.env.WORKLOAD_CHROMIUM_EXECUTABLE;
  browser = await chromium.launch({ headless: true, executablePath: chromiumPath });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors: string[] = [];
  const watch = (target: typeof page) => {
    target.on("pageerror", (error: Error) => errors.push(error.message));
    target.on("console", (message: { type(): string; text(): string }) => { if (message.type() === "error") errors.push(message.text()); });
  };
  watch(page);
  async function signIn(target: typeof page, address: string, fixtureUser: string) {
    await target.goto(address + "/login", { waitUntil: "networkidle" });
    await target.locator("#email").fill(loginEmail(fixtureUser));
    await target.locator("#password").fill(password);
    await target.locator('form button[type="submit"]').click();
    await target.waitForURL(address + "/");
  }
  async function open(target: typeof page, address: string) {
    assert.equal((await target.goto(address, { waitUntil: "networkidle" }))?.status(), 200);
  }
  async function noOverflow(width: number) {
    assert.deepEqual(await page.evaluate(() => [document.documentElement.clientWidth, document.documentElement.scrollWidth]), [width, width]);
  }
  const denied = await page.goto(base + "/workload");
  assert.equal(denied?.status(), 200);
  assert.equal(new URL(page.url()).pathname, "/login");
  await signIn(page, base, adminId);
  await open(page, base + "/workload" + params);
  await page.getByRole("heading", { name: "Điều phối", exact: true }).waitFor();
  for (const label of ["Dự án đang chạy", "Task quá hạn", "Triển khai 7 ngày tới", "Dự án thiếu phân công"]) {
    await page.getByRole("link", { name: new RegExp(label) }).waitFor();
  }
  console.log("1280: overview, KPI focus, URL filters and authorized navigation");
  await noOverflow(1280);
  await page.screenshot({ path: evidenceDir + "/overview-1280.png" });
  await page.getByRole("link", { name: /Task quá hạn/ }).press("Enter");
  await page.waitForURL((u: URL) => u.searchParams.get("focus") === "overdue" && u.searchParams.get("q") === query);
  await page.getByRole("heading", { name: /Dự án có task quá hạn/ }).waitFor();
  await page.getByRole("link", { name: "Lịch dự án", exact: true }).press("Enter");
  await page.waitForURL((u: URL) => u.pathname === "/workload/schedule" && u.searchParams.get("q") === query);
  await page.getByLabel("Tìm dự án").waitFor();
  const timeline = page.getByTestId("company-schedule");
  await timeline.getByText(eventOnly, { exact: true }).waitFor();
  await timeline.getByTitle("Ngày sự kiện " + formatDayMonth(today) + " · D-day").waitFor();
  await timeline.getByTitle(applicant + " · " + formatDayMonth(today) + ": 2 task đang mở").waitFor();
  await page.getByRole("heading", { name: /Chưa có lịch/ }).waitFor();
  await noOverflow(1280);
  await page.screenshot({ path: evidenceDir + "/schedule-1280.png" });
  console.log("1280: timeline, event markers, all-project counts and keyboard date navigation");
  await page.getByRole("link", { name: "Tới 4 tuần", exact: true }).press("Enter");
  await page.waitForURL((u: URL) => u.searchParams.get("from") === addDays(today, 21));
  await page.getByRole("link", { name: "Hôm nay", exact: true }).press("Enter");
  await page.waitForURL((u: URL) => !u.searchParams.has("from"));
  await page.getByLabel("Trạng thái dự án").selectOption("PENDING");
  await page.waitForURL((u: URL) => u.searchParams.get("status") === "PENDING");
  await timeline.getByText(other, { exact: true }).waitFor();
  await timeline.getByTitle("Ngày sự kiện " + formatDayMonth(addDays(today, -2)) + " · D+2").waitFor();
  await open(page, base + "/workload/schedule" + params + "&status=ALL");
  await timeline.getByTitle("Ngày sự kiện " + formatDayMonth(addDays(today, 2)) + " · D-2").waitFor();

  console.log("390: overview and schedule scroll within the content");
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, base + "/workload/schedule" + params + "&status=ALL");
  await page.getByLabel("Tìm dự án").waitFor();
  await noOverflow(390);
  assert.ok(await timeline.evaluate((element: HTMLElement) => element.scrollWidth > element.clientWidth));
  await page.screenshot({ path: evidenceDir + "/schedule-390.png" });
  await page.getByRole("button", { name: "Danh sách", exact: true }).press("Enter");
  await page.getByText(eventOnly, { exact: true }).waitFor();
  await noOverflow(390);
  await open(page, base + "/workload" + params);
  await noOverflow(390);
  await page.screenshot({ path: evidenceDir + "/overview-390.png" });

  console.log("Native source visibility and disabled route gates");
  const sourceHref = '/projects/' + activeId + '?view=gantt';
  for (const fixture of [
    { id: memberId, canOpen: true, role: "native member" },
    { id: outsiderId, canOpen: false, role: "outsider" },
    { id: accountDirectorId, canOpen: false, role: "account director without project membership" },
  ]) {
    const visitor = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const visitorPage = await visitor.newPage();
    watch(visitorPage);
    await signIn(visitorPage, base, fixture.id);
    await open(visitorPage, base + "/workload/schedule" + params);
    await visitorPage.getByText(active, { exact: true }).waitFor();
    const sourceLink = visitorPage.locator('a[href="' + sourceHref + '"]');
    assert.equal(await sourceLink.count(), fixture.canOpen ? 1 : 0, fixture.role);
    assert.equal(await visitorPage.getByTitle(new RegExp(privateName)).count(), fixture.canOpen ? 1 : 0, fixture.role);
    if (fixture.canOpen) {
      await sourceLink.click();
      await visitorPage.waitForURL(base + sourceHref);
      await visitorPage.getByRole("button", { name: "Gantt", exact: true }).waitFor();
    }
    await visitor.close();
  }

  const limited = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const limitedPage = await limited.newPage();
  watch(limitedPage);
  await signIn(limitedPage, base, outsiderId);
  await open(limitedPage, base + "/workload/schedule?forecast=1&team=" + teamId);
  await limitedPage.getByText("Chương trình CRM", { exact: true }).first().waitFor();
  const rendered = await limitedPage.content();
  assert.ok(!rendered.includes(crmName) && !rendered.includes(crmOpportunityId) && !rendered.includes("781348921"));
  await limited.close();

  const off = await start(false);
  const offContext = await browser.newContext();
  for (const route of ["/workload", "/workload/schedule"]) {
    const response = await offContext.request.get(off + route, { maxRedirects: 0 });
    assert.equal(response.status(), 404, route);
  }
  const offPage = await offContext.newPage();
  watch(offPage);
  await signIn(offPage, off, adminId);
  await open(offPage, off + "/projects/" + activeId);
  assert.equal(await offPage.locator('a[href="/workload"]').count(), 0);
  for (const route of ["/workload/balance", "/workload/levels", "/workload/settings"]) {
    const response = await context.request.get(base + route, { maxRedirects: 0 });
    assert.equal(response.status(), 404, route);
  }
  await assertWorkloadDatabaseIdentity(db);
  assert.equal(await db.task.count({ where: { projectId: { in: ids } } }), 3);
  assert.deepEqual(errors, []);
  console.log("stage-a portfolio browser gates passed");
} finally {
  await browser?.close();
  for (const server of servers) {
    if (!server.pid || server.exitCode !== null) continue;
    if (process.platform === "win32") {
      try { execFileSync("taskkill.exe", ["/PID", String(server.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }); }
      catch { server.kill(); }
    } else {
      server.kill();
    }
  }
  log.end();
  try {
    await db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      await tx.project.deleteMany({ where: { id: { in: ids }, ownerId: adminId } });
      await tx.opportunity.deleteMany({ where: { id: crmOpportunityId, clientId: crmClientId } });
      await tx.client.deleteMany({ where: { id: crmClientId, responsibleTeamId: teamId } });
      await tx.salesTeam.updateMany({ where: { id: teamId }, data: { leaderId: null } });
      await tx.account.deleteMany({ where: { teamId, userId: accountDirectorId } });
      await tx.salesTeam.deleteMany({ where: { id: teamId } });
      await tx.user.deleteMany({ where: { id: { in: users }, email: { in: users.map(loginEmail) } } });
    });
  } finally {
    await db.$disconnect();
  }
}
