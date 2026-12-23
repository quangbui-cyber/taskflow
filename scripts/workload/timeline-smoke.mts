import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { createWriteStream, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import bcrypt from "bcryptjs";
import { addDays, todayVN } from "../../lib/workload/timelineDates";
import { assertWorkloadDatabaseIdentity, assertWorkloadTestDatabaseUrl, createWorkloadTestDb, redactWorkloadDatabaseCredentials, workloadFixtureFingerprint, workloadTestEnvironment } from "../../tests/helpers/workloadTestDb";

if (process.argv.includes("--execution-party")) {
  const browserCheck = "./execution-party-browser.mts";
  await import(browserCheck);
  process.exit(0);
}

const modulePath = process.env.WORKLOAD_PLAYWRIGHT_MODULE ?? ".codex-tmp/wl-browser-tools/node_modules/playwright/index.mjs";
const { chromium } = await import(pathToFileURL(resolve(modulePath)).href);
const evidenceDir = process.env.WORKLOAD_STAGE_A_EVIDENCE_DIR ?? ".codex-tmp";
mkdirSync(evidenceDir, { recursive: true });

async function chooseLoopbackPort(): Promise<number> {
  const listener = createServer();
  try {
    await new Promise<void>((done, reject) => listener.once("error", reject).listen(0, "127.0.0.1", done));
    const address = listener.address();
    assert.ok(address && typeof address !== "string");
    return address.port;
  } finally {
    listener.close();
  }
}

const port = await chooseLoopbackPort();
const databaseUrl = assertWorkloadTestDatabaseUrl(process.env.WORKLOAD_TEST_DATABASE_URL);
const db = await createWorkloadTestDb(databaseUrl);
const ownerId = randomUUID();
const projectId = randomUUID();
const noCalendarId = randomUUID();
const outsiderId = randomUUID();
const outsiderEmail = "wl08-" + outsiderId + "@test.invalid";
const mainTaskId = randomUUID();
const secondTaskId = randomUUID();
const missingPlanId = randomUUID();
const groupId = randomUUID();
const milestoneId = randomUUID();
const email = "wl08-" + ownerId + "@test.invalid";
const password = randomBytes(24).toString("hex");
const secret = randomBytes(32).toString("hex");
const today = todayVN();
const start = addDays(today, 2);
const end = addDays(today, 4);
const due = addDays(today, 3);
const eventDay = addDays(today, 6);
const asDate = (day: string) => new Date(day + "T00:00:00Z");
const base = "http://127.0.0.1:" + port;
const route = base + "/projects/" + projectId;
const title = "WL08 Stage setup";
const secondTitle = "WL08 Vendor handoff";
const templateName = "WL08 Template " + ownerId.slice(0, 8);

const env: NodeJS.ProcessEnv = {
  ...workloadTestEnvironment(process.env, databaseUrl),
  NODE_ENV: "production",
  WORKLOAD_ENABLED: "true",
  WORKLOAD_PLANNING_ENABLED: "false",
  CRM_ENABLED: "false",
  CREATIVE_ENABLED: "false",
  SESSION_SECRET: secret,
  NEXT_TELEMETRY_DISABLED: "1",
};

let server: ReturnType<typeof spawn> | undefined;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
let log: ReturnType<typeof createWriteStream> | undefined;
const otherTasks = async () => workloadFixtureFingerprint(await db.task.findMany({
  where: { OR: [{ projectId: null }, { projectId: { notIn: [projectId, noCalendarId] } }] },
  orderBy: { id: "asc" },
  select: { id: true, updatedAt: true, status: true, dueDate: true, planningVersion: true },
}));
const before = await otherTasks();

function startNext(args: string[]) {
  const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", ...args], {
    env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
  });
  for (const output of [child.stdout, child.stderr]) {
    output?.setEncoding("utf8").on("data", (chunk: string) => log?.write(redactWorkloadDatabaseCredentials(chunk, databaseUrl)));
  }
  return child;
}

async function eventually<T>(label: string, find: () => Promise<T>, accept: (value: T) => boolean) {
  for (let count = 0; count < 80; count++) {
    const value = await find();
    if (accept(value)) return value;
    await delay(250);
  }
  throw new Error("Timed out checking " + label);
}

try {
  log = createWriteStream(evidenceDir + "/wl08-next.log");
  if (!process.argv.includes("--reuse-build")) {
    console.log("Build local Next.js app for the timeline smoke");
    const build = startNext(["build", "--webpack"]);
    const buildStatus = await new Promise<number | null>((done, reject) => {
      build.once("error", reject);
      build.once("close", done);
    });
    assert.equal(buildStatus, 0, "Local Next.js build failed. See .codex-tmp/wl08-next.log.");
  }

  await db.$transaction(async (tx) => {
    await assertWorkloadDatabaseIdentity(tx);
    await tx.user.create({ data: { id: ownerId, email, name: "WL08 Browser Admin", role: "ADMIN", passwordHash: await bcrypt.hash(password, 10) } });
    await tx.user.create({ data: { id: outsiderId, email: outsiderEmail, name: "WL08 Outside Project", role: "MEMBER", passwordHash: await bcrypt.hash(password, 10) } });
    await tx.project.createMany({ data: [
      { id: projectId, name: "WL08 Project with calendar", category: "INTERNAL", ownerId },
      { id: noCalendarId, name: "WL08 Project without calendar", category: "INTERNAL", ownerId },
    ] });
    await tx.taskTimelineGroup.create({ data: { id: groupId, projectId, name: "WL08 Delivery", kind: "PHASE" } });
    await tx.workCalendarVersion.create({ data: {
      projectId, effectiveFrom: asDate(addDays(today, -30)), weekdays: [1, 2, 3, 4, 5], exceptions: [], version: 1,
    } });
    await tx.projectMilestone.create({ data: {
      id: milestoneId, projectId, title: "WL08 Event", onDate: asDate(eventDay), isEventDay: true,
    } });
    await tx.task.createMany({ data: [
      { id: mainTaskId, title, projectId, creatorId: ownerId, dueDate: new Date(due + "T09:00:00Z"), timelineGroupId: groupId },
      { id: secondTaskId, title: secondTitle, projectId, creatorId: ownerId },
      { id: missingPlanId, title: "WL08 Missing calendar task", projectId: noCalendarId, creatorId: ownerId },
    ] });
  });

  server = startNext(["start", "--hostname", "127.0.0.1", "--port", String(port)]);
  await eventually("isolated app port", async () => {
    assert.equal(server?.exitCode, null, "Next process stopped");
    return fetch(base + "/login").then((response) => response.ok, () => false);
  }, Boolean);

  browser = await chromium.launch({ headless: true, executablePath: process.env.WORKLOAD_CHROMIUM_EXECUTABLE });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const errors: string[] = [];
  page.on("pageerror", (error: Error) => { errors.push(error.message); console.error(error.message); });
  page.on("console", (message: { type(): string; text(): string }) => {
    if (message.type() === "error") { errors.push(message.text()); console.error(message.text()); }
  });
  const button = (name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
  const dialog = () => page.getByRole("dialog");
  async function goto(url: string) {
    const response = await page.goto(url, { waitUntil: "networkidle" });
    assert.equal(response?.status(), 200);
  }
  async function noOverflow(width: number) {
    const geometry = await page.evaluate(() => [document.documentElement.clientWidth, document.documentElement.scrollWidth]);
    assert.deepEqual(geometry, [width, width], "page has horizontal overflow");
  }
  async function tabTo(field: ReturnType<typeof button>) {
    for (let count = 0; count < 26; count++) {
      if (await field.evaluate((element: HTMLElement) => element === document.activeElement)) return;
      await page.keyboard.press("Tab");
    }
    throw new Error("Control is unreachable by Tab: " + field);
  }
  async function chooseByKeyboard(field: ReturnType<typeof button>, value: string) {
    await tabTo(field);
    const index = await field.evaluate((element: HTMLSelectElement, target: string) => Array.from((element as HTMLSelectElement).options).findIndex((option) => option.value === target), value);
    assert.ok(index >= 0);
    await page.keyboard.press("Home");
    for (let count = 0; count < index; count++) await page.keyboard.press("ArrowDown");
    assert.equal(await field.inputValue(), value);
  }

  await goto(base + "/login");
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(password);
  await page.locator('form button[type="submit"]').click();
  await page.waitForURL(base + "/");
  console.log("1280: create a native quick task, change status and result before planning");
  await goto(route);
  const quickTitle = "WL08 Native quick task";
  const todo = page.locator('[data-board-column="TODO"]');
  await todo.getByRole("button", { name: "Thêm task", exact: true }).click();
  await page.getByPlaceholder("Nhập tên task...").fill(quickTitle);
  await dialog().getByRole("button", { name: "Tạo task", exact: true }).click();
  await dialog().waitFor({ state: "hidden" });
  const findQuick = () => db.task.findMany({ where: { projectId, title: quickTitle } });
  const [quick] = await eventually("native quick create", findQuick, (rows) => rows.length === 1);
  assert.equal(quick.plannedStartOn, null);
  await page.getByText(quickTitle, { exact: true }).click();
  await page.waitForURL(route + "?task=" + quick.id);
  await dialog().getByRole("button", { name: "Trạng thái", exact: true }).click();
  await page.getByRole("option", { name: "Đang làm", exact: true }).click();
  await dialog().getByLabel("Kết quả công việc").fill("Đã chạy thử cùng nhà cung cấp.");
  await dialog().getByRole("button", { name: "Lưu thay đổi", exact: true }).click();
  await dialog().waitFor({ state: "hidden" });
  const [inProgress] = await eventually("native status before scheduling", findQuick, (rows) => rows[0]?.status === "IN_PROGRESS");
  assert.equal(inProgress.plannedStartOn, null);
  assert.equal(inProgress.result, "Đã chạy thử cùng nhà cung cấp.");
  await button("Gantt").click();
  await page.waitForURL(route + "?view=gantt");
  await page.getByText("Chưa lên kế hoạch", { exact: true }).first().waitFor();
  const quickButton = button(quickTitle);
  await quickButton.scrollIntoViewIfNeeded();
  const quickRow = quickButton.locator("xpath=ancestor::div[contains(@class,'group/row')][1]");
  const leftPanel = await quickRow.locator(":scope > div").first().boundingBox();
  const track = await quickRow.locator(".cursor-cell").boundingBox();
  assert.ok(leftPanel && track);
  const drawFromX = Math.max(track.x, leftPanel.x + leftPanel.width) + 16;
  const drawY = track.y + track.height / 2;
  await page.mouse.move(drawFromX, drawY);
  await page.mouse.down();
  await page.mouse.move(drawFromX + 64, drawY, { steps: 4 });
  await page.mouse.up();
  await button("Lưu lịch mới").click();
  const [quickPlanned] = await eventually("date range drawn for the quick task", findQuick, (rows) => !!rows[0]?.plannedEndOn);
  assert.ok(quickPlanned.plannedStartOn && quickPlanned.plannedEndOn && quickPlanned.plannedStartOn < quickPlanned.plannedEndOn);
  assert.equal(quickPlanned.id, quick.id);
  await noOverflow(1280);

  console.log("1280: same native task, commitment and date-only plan");
  await goto(route + "?view=gantt&task=" + mainTaskId);
  await dialog().getByLabel("Tên task").waitFor();
  assert.equal(await dialog().getByLabel("Tên task").inputValue(), title);
  await dialog().getByText("Hạn cam kết", { exact: true }).waitFor();
  await dialog().getByLabel("Bắt đầu kế hoạch").fill(start);
  await eventually("plan editor received start date", () => dialog().getByLabel("Kết thúc kế hoạch").inputValue(), (date) => date === start);
  await dialog().getByLabel("Kết thúc kế hoạch").fill(end);
  const [validRequest] = await Promise.all([
    page.waitForRequest((request: { method(): string; postData(): string | null }) => request.method() === "POST" && request.postData()?.includes("expectedTaskUpdatedAt")),
    dialog().getByRole("button", { name: "Lưu lịch", exact: true }).click(),
  ]);
  const saved = await eventually("persisted date-only range", async () => {
    const error = await dialog().getByRole("alert").first().textContent({ timeout: 200 }).catch(() => null);
    assert.equal(error, null, "the editor rejected the save");
    return db.task.findUnique({ where: { id: mainTaskId } });
  }, (task) => task?.plannedEndOn?.toISOString() === asDate(end).toISOString());
  assert.equal(saved?.dueDate?.toISOString(), due + "T09:00:00.000Z");
  console.log("1280: direct action requires current login and native access");
  const guest = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const actionHeaders: Record<string, string> = { ...validRequest.headers(), origin: base };
  for (const name of ["cookie", "host", "content-length"]) delete actionHeaders[name];
  const current = await db.task.findUniqueOrThrow({ where: { id: mainTaskId } });
  const currentPayload = validRequest.postData()
    .replace('"expectedPlanningVersion":0', '"expectedPlanningVersion":' + current.planningVersion)
    .replace(/"expectedTaskUpdatedAt":"[^"]+"/, '"expectedTaskUpdatedAt":"' + current.updatedAt.toISOString() + '"')
    .replace('"plannedEndOn":"' + end + '"', '"plannedEndOn":"' + addDays(end, 1) + '"');
  assert.ok(currentPayload.includes('"expectedPlanningVersion":' + current.planningVersion) && currentPayload.includes(current.updatedAt.toISOString()));
  const unauthenticated = await guest.request.post(validRequest.url(), { headers: actionHeaders, data: currentPayload });
  assert.match(await unauthenticated.text(), /FORBIDDEN|NEXT_REDIRECT|\/login|NEXT_HTTP_ERROR_FALLBACK/);
  assert.deepEqual(await db.task.findUniqueOrThrow({ where: { id: mainTaskId } }), saved);
  const outsider = await guest.newPage();
  await outsider.goto(base + "/login", { waitUntil: "networkidle" });
  await outsider.locator("#email").fill(outsiderEmail);
  await outsider.locator("#password").fill(password);
  await outsider.locator('form button[type="submit"]').click();
  await outsider.waitForURL(base + "/");
  const denied = await guest.request.post(validRequest.url(), { headers: actionHeaders, data: currentPayload });
  assert.match(await denied.text(), /FORBIDDEN|NOT_FOUND|NEXT_REDIRECT|NEXT_HTTP_ERROR_FALLBACK/);
  assert.deepEqual(await db.task.findUniqueOrThrow({ where: { id: mainTaskId } }), current);
  await guest.close();

  await page.reload({ waitUntil: "networkidle" });
  assert.equal(await dialog().getByLabel("Kết thúc kế hoạch").inputValue(), end);
  await goto(route + "?task=" + mainTaskId);
  assert.equal(await dialog().getByLabel("Tên task").inputValue(), title);
  assert.equal(await dialog().getByLabel("Kết thúc kế hoạch").inputValue(), end);
  await dialog().getByRole("button", { name: "Đóng", exact: true }).click();
  await page.waitForURL(route);
  await button("Gantt").click();
  await page.waitForURL(route + "?view=gantt");

  console.log("1280: keyboard dependency create and edit with one DB edge");
  await button("Cấu trúc kế hoạch").press("Enter");
  const dependencies = dialog().getByRole("button", { name: "Phụ thuộc", exact: true });
  await tabTo(dependencies);
  await page.keyboard.press("Enter");
  await chooseByKeyboard(dialog().getByLabel("Việc trước", { exact: true }), mainTaskId);
  await chooseByKeyboard(dialog().getByLabel("Việc sau", { exact: true }), secondTaskId);
  await tabTo(dialog().getByRole("button", { name: "Thêm", exact: true }));
  await page.keyboard.press("Enter");
  const findEdge = () => db.taskDependency.findFirst({ where: { predecessorId: mainTaskId, successorId: secondTaskId } });
  const edge = await eventually("persisted keyboard dependency", findEdge, (row) => row?.type === "FS");
  const edit = dialog().getByRole("button", { name: /^Sửa liên kết/ });
  await edit.waitFor();
  await dialog().focus();
  await tabTo(edit);
  await page.keyboard.press("Enter");
  await chooseByKeyboard(dialog().getByLabel("Kiểu liên kết"), "SS");
  const lag = dialog().getByRole("spinbutton", { name: /Số ngày làm việc chờ/ });
  await tabTo(lag);
  await page.keyboard.press("ArrowUp");
  await tabTo(dialog().getByRole("button", { name: "Lưu liên kết", exact: true }));
  await page.keyboard.press("Enter");
  const edited = await eventually("edited keyboard dependency", findEdge, (row) => row?.type === "SS");
  assert.equal(edited?.id, edge?.id);
  assert.equal(edited?.version, (edge?.version ?? 0) + 1);
  assert.equal(edited?.lagWorkingDays, 1);
  await page.keyboard.press("Escape");
  await dialog().waitFor({ state: "hidden" });

  console.log("1280: project group and milestone created through native forms");
  await button("Thêm").click();
  await page.getByRole("menuitem", { name: "Giai đoạn", exact: true }).click();
  await dialog().getByLabel("Tên giai đoạn hoặc mảng mới").fill("WL08 Added phase");
  await dialog().getByRole("button", { name: "Thêm", exact: true }).click();
  await eventually("new native group", () => db.taskTimelineGroup.count({ where: { projectId, name: "WL08 Added phase" } }), (count) => count === 1);
  await dialog().getByRole("button", { name: "Mốc", exact: true }).click();
  await dialog().getByLabel("Tên mốc mới").fill("WL08 Check-in");
  await dialog().getByLabel("Ngày của mốc mới").fill(end);
  await dialog().getByRole("button", { name: "Thêm", exact: true }).click();
  await eventually("new native milestone", () => db.projectMilestone.count({ where: { projectId, title: "WL08 Check-in" } }), (count) => count === 1);
  await dialog().getByRole("button", { name: "Đóng", exact: true }).click();

  console.log("1280: milestone link and countdown persist");
  await page.getByText("D-6", { exact: true }).first().waitFor();
  await button("Cấu trúc kế hoạch").click();
  await dialog().getByRole("button", { name: "Mốc", exact: true }).click();
  const milestoneTask = dialog().getByLabel("Việc gắn với WL08 Event");
  await milestoneTask.selectOption(mainTaskId);
  await milestoneTask.locator("xpath=ancestor::form").getByRole("button", { name: "Gắn việc vào mốc", exact: true }).click();
  await eventually("persisted milestone link", () => db.milestoneTaskConstraint.count({ where: { milestoneId, taskId: mainTaskId } }), (count) => count === 1);
  assert.equal((await db.projectMilestone.findUniqueOrThrow({ where: { id: milestoneId } })).isFixed, false);
  const eventInput = dialog().getByLabel("Ngày của mốc WL08 Event");
  for (const [date, label] of [[today, "D-day"], [addDays(today, -1), "D+1"], [eventDay, "D-6"]] as const) {
    await eventInput.fill(date);
    await dialog().getByRole("button", { name: "Lưu ngày", exact: true }).click();
    await page.getByText(label, { exact: true }).first().waitFor();
  }
  await dialog().getByRole("button", { name: "Đóng", exact: true }).click();

  console.log("1280: create in group, retry a stale placement and save/apply a template");
  const newTitle = "WL08 Added in group";
  const findNewTask = () => db.task.findMany({ where: { projectId, title: newTitle } });
  let injectedStale = false;
  await page.route(route + "**", async (intercept: { request(): { postData(): string | null; method(): string }; continue(): Promise<void> }) => {
    const request = intercept.request();
    const data = request.postData();
    if (!injectedStale && request.method() === "POST" && data?.includes("expectedTaskUpdatedAt") && data.includes(groupId)) {
      await db.$transaction(async (tx) => {
        await assertWorkloadDatabaseIdentity(tx);
        const task = await tx.task.findFirstOrThrow({ where: { projectId, title: newTitle, creatorId: ownerId } });
        await tx.task.update({
          where: { id: task.id },
          data: { updatedAt: new Date(task.updatedAt.valueOf() + 1000) },
        });
      });
      injectedStale = true;
    }
    await intercept.continue();
  });
  await button("Thêm việc vào WL08 Delivery").click();
  const newTask = page.getByLabel("Tên việc mới");
  await newTask.fill(newTitle);
  await newTask.press("Enter");
  const retry = button("Thử xếp việc vào nhóm");
  await retry.waitFor();
  assert.ok(injectedStale);
  const unplaced = await findNewTask();
  assert.equal(unplaced.length, 1);
  assert.equal(unplaced[0].timelineGroupId, null);
  await retry.click();
  const placed = await eventually("same native task grouped on retry", findNewTask, (rows) => rows.length === 1 && rows[0].timelineGroupId === groupId);
  assert.equal(placed[0].id, unplaced[0].id);
  await page.unroute(route + "**");
  await button("Thêm").click();
  await page.getByRole("menuitem", { name: "Lưu thành template" }).click();
  await dialog().getByPlaceholder("Gala dinner 300 khách").fill(templateName);
  await dialog().getByRole("button", { name: "Lưu template", exact: true }).click();
  await dialog().waitFor({ state: "hidden" });
  assert.equal(await db.timelineTemplate.count({ where: { name: templateName, ownerId } }), 1);
  await button("Thêm").click();
  await page.getByRole("menuitem", { name: "Từ template" }).click();
  await dialog().getByRole("radio", { name: new RegExp(templateName) }).click();
  await dialog().getByLabel("Ngày sự kiện").fill(eventDay);
  await dialog().getByRole("checkbox", { name: new RegExp(quickTitle) }).uncheck();
  await dialog().getByRole("button", { name: "Tạo 1 việc", exact: true }).click();
  await dialog().waitFor({ state: "hidden" });
  assert.equal(await db.task.count({ where: { projectId, title } }), 2);

  console.log("390: Gantt, Kanban, shared editor and no-calendar DB");
  await page.setViewportSize({ width: 390, height: 844 });
  await goto(base + "/projects/" + noCalendarId + "?view=gantt");
  await page.getByText("Chưa lên kế hoạch", { exact: true }).first().waitFor();
  await noOverflow(390);
  assert.equal(await db.workCalendarVersion.count({ where: { projectId: noCalendarId } }), 0);
  await goto(route + "?view=gantt");
  await button("Gantt").waitFor();
  await noOverflow(390);
  await page.screenshot({ path: evidenceDir + "/wl08-gantt-390.png" });
  await goto(route + "?task=" + mainTaskId);
  assert.equal(await dialog().getByLabel("Kết thúc kế hoạch").inputValue(), end);
  await noOverflow(390);
  await page.screenshot({ path: evidenceDir + "/wl08-kanban-edit-390.png" });
  await page.setViewportSize({ width: 1280, height: 900 });
  await goto(route + "?view=gantt");
  await button("Gantt").waitFor();
  await noOverflow(1280);
  await page.screenshot({ path: evidenceDir + "/wl08-gantt-1280.png" });
  assert.deepEqual(errors, []);
  assert.equal(await otherTasks(), before);
  console.log("wl-08 browser gates passed");
} finally {
  await browser?.close();
  if (server?.pid && server.exitCode === null) {
    if (process.platform === "win32") {
      try { execFileSync("taskkill.exe", ["/PID", String(server.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }); }
      catch { server.kill(); }
    } else {
      server.kill();
    }
  }
  log?.end();
  try {
    await db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      await tx.timelineAudit.deleteMany({ where: { OR: [{ projectId: { in: [projectId, noCalendarId] } }, { actorId: ownerId }] } });
      await tx.project.deleteMany({ where: { id: { in: [projectId, noCalendarId] }, ownerId } });
      await tx.timelineTemplate.deleteMany({ where: { ownerId, name: templateName } });
      await tx.user.deleteMany({ where: { id: { in: [ownerId, outsiderId] }, email: { in: [email, outsiderEmail] } } });
    });
  } finally {
    await db.$disconnect();
  }
}
