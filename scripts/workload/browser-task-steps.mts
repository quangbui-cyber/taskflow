import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import bcrypt from "bcryptjs";
import { fingerprintWorkloadDatabase } from "./fingerprint.mjs";
import { loadCompanyWorkloadInputs } from "../../lib/workload/loadData";
import { recordNewTaskRevisionsTx } from "../../lib/workload/revisionBootstrap";
import { readCompanyTaskAssignments } from "../../lib/workload/sources";
import { countOpenTasksByPersonDay } from "../../lib/workload/taskCounts";
import { addDays, todayVN } from "../../lib/workload/timelineDates";
import {
  assertWorkloadDatabaseIdentity, assertWorkloadTestDatabaseUrl, createWorkloadTestDb,
  redactWorkloadDatabaseCredentials, workloadTestEnvironment, WORKLOAD_TEST_DATABASE,
} from "../../tests/helpers/workloadTestDb";

const output = resolve(".codex-tmp/wl50-evidence");
await mkdir(output, { recursive: true });
const modulePath = process.env.WORKLOAD_PLAYWRIGHT_MODULE ?? ".codex-tmp/wl-browser-tools/node_modules/playwright/index.mjs";
const { chromium } = await import(pathToFileURL(resolve(modulePath)).href);
const url = assertWorkloadTestDatabaseUrl(process.env.WORKLOAD_TEST_DATABASE_URL);
const db = await createWorkloadTestDb(url);
process.env.WORKLOAD_ENABLED = "true";
process.env.WORKLOAD_PLANNING_ENABLED = "true";
const [ownerId, otherId, projectId, parentId, programId, bootstrapId] = Array.from({ length: 6 }, () => randomUUID());
const users = [ownerId, otherId];
const secret = randomBytes(32).toString("hex");
const password = randomBytes(24).toString("hex");
const today = todayVN();
const start = addDays(today, 1);
const end = addDays(today, 4);
const parentTitle = "WL50 Parent";
const stepTitles = ["WL50 Set up", "WL50 Review", "WL50 Deliver", "WL50 Archive"];
const templateName = "WL50 Mẫu việc " + ownerId.slice(0, 8);
const eventName = "WL50 Mẫu sự kiện " + ownerId.slice(0, 8);
const errors: string[] = [];
const checks: { name: string; width: number; status: number; scrollWidth: number; screenshot: string }[] = [];
const cases: string[] = [];
const before = await fingerprintWorkloadDatabase(db);
let server: ReturnType<typeof spawn> | undefined;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const log = createWriteStream(join(output, "browser-process.log"));

async function eventually<T>(fn: () => Promise<T>, ready: (value: T) => boolean, label: string) {
  for (let i = 0; i < 100; i++) {
    const value = await fn();
    if (ready(value)) return value;
    await delay(250);
  }
  throw new Error("Timed out: " + label);
}

async function port() {
  const listener = createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const address = listener.address();
  assert.ok(address && typeof address !== "string");
  await new Promise<void>((done) => listener.close(() => done()));
  return address.port;
}

try {
  const hash = await bcrypt.hash(password, 10);
  await db.$transaction(async (tx) => {
    await assertWorkloadDatabaseIdentity(tx);
    await tx.user.createMany({ data: users.map((id) => ({
      id, email: id + "@test.invalid", name: id === ownerId ? "WL50 Admin" : "WL50 PIC",
      passwordHash: hash, role: id === ownerId ? "ADMIN" : "MEMBER",
    })) });
    await tx.project.create({ data: {
      id: projectId, ownerId, name: "WL50 Steps project", category: "INTERNAL", executionStartAt: new Date(start),
      members: { create: users.map((userId) => ({ userId })) },
    } });
    await tx.workCalendarVersion.create({ data: {
      projectId, effectiveFrom: new Date(today), weekdays: [1, 2, 3, 4, 5, 6, 7], exceptions: [], version: 1,
    } });
    await tx.workloadProgram.create({ data: { id: programId, canonicalKey: "wl50:" + programId } });
    await tx.sourceBinding.create({ data: {
      kind: "PROJECT", sourceId: projectId, programId, phase: "DELIVERY", layer: "CONFIRMED", effectiveFrom: new Date(today),
    } });
    await tx.revisionBootstrapRun.create({ data: {
      id: bootstrapId, sourceCommit: bootstrapId, cutoverAt: new Date(), status: "COMPLETE", checksum: "0".repeat(64),
      counts: { tasks: 0, revisions: 0, unplanned: 0, withoutAuditedStart: 0, withAuditedStart: 0 },
    } });
    const parent = await tx.task.create({ data: {
      id: parentId, title: parentTitle, projectId, creatorId: ownerId, assigneeId: ownerId,
      dueDate: new Date(end + "T10:00:00Z"), plannedStartOn: new Date(start), plannedEndOn: new Date(end),
    } });
    await recordNewTaskRevisionsTx(tx, [parent]);
  });

  const localPort = await port();
  const base = "http://127.0.0.1:" + localPort;
  const project = base + "/projects/" + projectId;
  const gantt = project + "?view=gantt";
  server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(localPort)], {
    env: {
      ...workloadTestEnvironment(process.env, url), NODE_ENV: "production", SESSION_SECRET: secret,
      CRM_ENABLED: "false", WORKLOAD_ENABLED: "true", WORKLOAD_PLANNING_ENABLED: "false",
      CREATIVE_ENABLED: "false", NEXT_TELEMETRY_DISABLED: "1",
    },
    windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
  });
  for (const stream of [server.stdout, server.stderr]) stream?.setEncoding("utf8").on("data", (chunk: string) =>
    log.write(redactWorkloadDatabaseCredentials(chunk, url).replaceAll(secret, "[redacted]")));
  await eventually(
    () => fetch(base + "/login").then((response) => response.ok, () => false), Boolean, "loopback Next.js",
  );
  browser = await chromium.launch({ headless: true, executablePath: process.env.WORKLOAD_CHROMIUM_EXECUTABLE ??
    (process.platform === "win32" ? join(homedir(), "AppData/Local/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-win64/chrome-headless-shell.exe") : undefined),
  });

  const activeBrowser = browser;
  async function login(userId: string, width: number) {
    const context = await activeBrowser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    const page = await context.newPage();
    page.setDefaultTimeout(18_000);
    page.on("pageerror", (error: Error) => errors.push(error.message));
    page.on("console", (message: { type(): string; text(): string }) => {
      if (message.type() === "error") errors.push(message.text());
    });
    assert.equal((await page.goto(base + "/login"))?.status(), 200);
    await page.locator("#email").fill(userId + "@test.invalid");
    await page.locator("#password").fill(password);
    await page.locator('form button[type="submit"]').click();
    await page.waitForURL((address: URL) => address.pathname !== "/login");
    return { context, page };
  }

  const { page, context } = await login(ownerId, 1280);
  const dialog = () => page.getByRole("dialog");
  const goto = async (address: string) => {
    const response = await page.goto(address, { waitUntil: "networkidle" });
    assert.equal(response?.status(), 200);
    return response!.status() as number;
  };
  const capture = async (currentPage: typeof page, name: string, width: number, status: number) => {
    const scrollWidth: number = await currentPage.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(scrollWidth <= width, `${name} overflow: ${scrollWidth} > ${width}`);
    const screenshot = name + "-" + width + ".png";
    await currentPage.screenshot({ path: join(output, screenshot), fullPage: true });
    checks.push({ name, width, status, scrollWidth, screenshot });
  };

  const load = async () => {
    const result = await loadCompanyWorkloadInputs(db, { id: ownerId }, {
      from: start, to: end, asOf: new Date(), programIds: [programId], prepareOfficial: false,
    });
    assert.ok(result.ok, JSON.stringify(result));
    return result.taskDays.filter(({ on, planned }) => on === start && planned);
  };
  assert.deepEqual((await load()).map(({ taskId }) => taskId), [parentId]);

  const parentUrl = gantt + "&task=" + parentId;
  const status = await goto(parentUrl);
  await dialog().getByRole("heading", { name: "Các bước" }).waitFor();
  assert.equal(await dialog().getByText(/checklist|Dạng bước/i).count(), 0);
  await dialog().getByRole("button", { name: "Template", exact: true }).click();
  await dialog().getByRole("button", { name: "Tạo template", exact: true }).click();
  await dialog().getByRole("textbox", { name: "Tên template việc" }).fill(templateName);
  for (const [index, title] of stepTitles.entries()) {
    if (index >= 2) await dialog().getByRole("button", { name: "Thêm bước", exact: true }).click();
    await dialog().getByRole("textbox", { name: "Tên bước", exact: true }).nth(index).fill(title);
  }
  await dialog().getByRole("button", { name: "Lưu template", exact: true }).click();
  const template = await eventually(
    () => db.taskStepTemplate.findFirst({ where: { name: templateName, ownerId }, include: { steps: true } }),
    (saved) => saved?.steps.length === 4, "private template",
  );
  assert.ok(template && !template.shared);
  const guest = await login(otherId, 1280);
  try {
    assert.equal((await guest.page.goto(parentUrl, { waitUntil: "networkidle" }))?.status(), 200);
    await guest.page.getByRole("button", { name: "Template", exact: true }).click();
    await guest.page.getByRole("button", { name: "Tạo template", exact: true }).waitFor();
    assert.equal(await guest.page.getByRole("radio", { name: new RegExp(templateName) }).count(), 0);
    await dialog().getByRole("radio", { name: new RegExp(templateName) }).click();
    await dialog().getByRole("button", { name: "Sửa template " + templateName }).click();
    await dialog().getByRole("checkbox", { name: "Chia sẻ cho cả công ty" }).check();
    await dialog().locator("form").getByRole("button", { name: "Lưu thay đổi", exact: true }).click();
    await eventually(() => db.taskStepTemplate.findUnique({ where: { id: template.id } }), (saved) => saved?.shared === true, "shared template");

    assert.equal((await guest.page.reload({ waitUntil: "networkidle" }))?.status(), 200);
    await guest.page.getByRole("button", { name: "Template", exact: true }).click();
    await guest.page.getByRole("radio", { name: new RegExp(templateName) }).click();
    await guest.page.getByRole("button", { name: "Thêm 4 bước" }).waitFor();
    assert.equal(await guest.page.getByRole("button", { name: "Sửa template " + templateName }).count(), 0);
  } finally {
    await guest.context.close();
  }
  cases.push("private-shared-permissions");
  await dialog().getByRole("radio", { name: new RegExp(templateName) }).click();
  await dialog().getByLabel("PIC của bước " + stepTitles[0]).selectOption(otherId);
  await dialog().getByLabel("PIC của bước " + stepTitles[1]).selectOption(otherId);
  await dialog().getByRole("button", { name: "Thêm 4 bước", exact: true }).click();
  const children = await eventually(() => db.task.findMany({
    where: { parentTaskId: parentId }, orderBy: { order: "asc" },
  }), (rows) => rows.length === 4, "four template steps");
  assert.deepEqual(children.map(({ title }) => title), stepTitles);
  assert.deepEqual(children.map(({ assigneeId, plannedStartOn }) => [assigneeId, plannedStartOn]),
    [[otherId, null], [otherId, null], [ownerId, null], [ownerId, null]]);
  assert.deepEqual((await load()).map(({ taskId }) => taskId), [parentId]);
  await dialog().getByText("0/4", { exact: true }).waitFor();
  await capture(page, "steps-dialog", 1280, status);
  await dialog().getByRole("button", { name: "Đóng", exact: true }).click();
  const row = (title: string) => page.getByRole("button", { name: title, exact: true });
  const parentBox = await row(parentTitle).boundingBox();
  assert.ok(parentBox);
  for (const title of stepTitles) {
    const box = await row(title).boundingBox();
    assert.ok(box && box.y > parentBox.y && box.x > parentBox.x, title + " is indented below parent");
  }
  cases.push("four-unplanned-steps-with-pic", "gantt-indentation");

  for (const child of children.slice(0, 2)) {
    await goto(gantt + "&task=" + child.id);
    await dialog().getByLabel("Bắt đầu kế hoạch").fill(start);
    await dialog().getByLabel("Kết thúc kế hoạch").fill(end);
    await dialog().getByRole("button", { name: "Lưu lịch", exact: true }).click();
    await eventually(() => db.task.findUnique({ where: { id: child.id } }), (saved) => !!saved?.plannedEndOn, "step dates");
  }
  const stepLoad = await load();
  assert.deepEqual(stepLoad.map(({ taskId }) => taskId).sort(), children.slice(0, 2).map(({ id }) => id).sort());
  assert.ok(stepLoad.every(({ people }) => people.some(({ userId }) => userId === otherId)));
  const assignments = await readCompanyTaskAssignments(db, start, end, today);
  assert.ok(assignments);
  const fixtureIds = new Set([parentId, ...children.map(({ id }) => id)]);
  const count = countOpenTasksByPersonDay(assignments.filter(({ id }) => fixtureIds.has(id)), start, end, today);
  assert.deepEqual(count.find(({ userId }) => userId === otherId)?.counts[0], { date: start, count: 2 });
  assert.equal(count.find(({ userId }) => userId === ownerId)?.counts.length, 0);
  cases.push("scheduled-step-load-and-counts");

  const boardStatus = await goto(project);
  assert.equal(await page.getByText(stepTitles[0], { exact: true }).count(), 0);
  await page.getByRole("checkbox", { name: /Hiện cả bước/ }).check();
  await page.getByText(stepTitles[0], { exact: true }).waitFor();
  await page.getByText("Bước của " + parentTitle).first().waitFor();
  await capture(page, "kanban-steps", 1280, boardStatus);
  cases.push("kanban-toggle");

  const progressChild = children[0];
  for (const [label, status] of [["Đang làm", "IN_PROGRESS"], ["Hoàn thành", "DONE"]]) {
    await goto(gantt + "&task=" + progressChild.id);
    await dialog().getByRole("button", { name: "Trạng thái", exact: true }).click();
    await page.getByRole("option", { name: label, exact: true }).click();
    await dialog().getByRole("button", { name: "Lưu thay đổi", exact: true }).click();
    await eventualStatus(progressChild.id, status);
  }
  async function eventualStatus(taskId: string, status: string) {
    await eventually(() => db.task.findUnique({ where: { id: taskId } }), (saved) => saved?.status === status, status);
  }
  await goto(parentUrl);
  await dialog().getByText("1/4", { exact: true }).waitFor();
  assert.equal((await db.task.findUniqueOrThrow({ where: { id: parentId } })).status, "TODO");
  await dialog().getByRole("button", { name: "Thao tác", exact: true }).click();
  page.once("dialog", (confirmation: { accept(): Promise<void> }) => confirmation.accept());
  await dialog().getByRole("menuitem", { name: "Xoá task", exact: true }).click();
  await page.getByText("Hãy xoá các bước trước khi xoá việc cha.", { exact: true }).waitFor();
  assert.equal(await db.task.count({ where: { id: parentId } }), 1);
  cases.push("status-progress-parent-unchanged", "parent-delete-denied");

  await goto(gantt);
  await page.getByRole("button", { name: "Thêm", exact: true }).click();
  await page.getByRole("menuitem", { name: "Lưu thành template" }).click();
  await dialog().getByPlaceholder("Gala dinner 300 khách").fill(eventName);
  await dialog().getByRole("button", { name: "Lưu template", exact: true }).click();
  await dialog().waitFor({ state: "hidden" });
  const event = await db.timelineTemplate.findFirstOrThrow({ where: { name: eventName, ownerId }, include: { tasks: true } });
  assert.deepEqual(event.tasks.map(({ title }) => title), [parentTitle]);
  await page.getByRole("button", { name: "Thêm", exact: true }).click();
  await page.getByRole("menuitem", { name: "Từ template" }).click();
  await dialog().getByRole("radio", { name: new RegExp(eventName) }).click();
  await dialog().getByLabel("Ngày sự kiện").fill(start);
  assert.equal(await dialog().getByText(/template việc/i).count(), 0);
  await dialog().getByRole("button", { name: "Tạo 1 việc", exact: true }).click();
  await dialog().waitFor({ state: "hidden" });
  assert.equal(await db.task.count({ where: { projectId, title: parentTitle, parentTaskId: null } }), 2);
  cases.push("event-template-independent");

  const mobile = await login(ownerId, 390);
  try {
    const response = await mobile.page.goto(parentUrl, { waitUntil: "networkidle" });
    assert.equal(response?.status(), 200);
    await mobile.page.getByRole("heading", { name: "Các bước" }).waitFor();
    await mobile.page.getByText("1/4", { exact: true }).last().waitFor();
    await capture(mobile.page, "steps-dialog", 390, 200);
    assert.equal((await mobile.page.goto(project, { waitUntil: "networkidle" }))?.status(), 200);
    await mobile.page.getByRole("checkbox", { name: /Hiện cả bước/ }).check();
    await mobile.page.getByText(stepTitles[0], { exact: true }).waitFor();
    await capture(mobile.page, "kanban-steps", 390, 200);
  } finally {
    await mobile.context.close();
  }
  await context.close();
  assert.deepEqual(errors, []);
} catch (error) {
  errors.push(redactWorkloadDatabaseCredentials(error instanceof Error ? error.message : String(error), url));
  throw error;
} finally {
  try {
    await browser?.close();
    if (server?.pid && server.exitCode === null && server.signalCode === null) {
      const exited = once(server, "exit");
      if (process.platform === "win32") {
        try { execFileSync("taskkill.exe", ["/PID", String(server.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }); }
        catch { server.kill(); }
      } else server.kill();
      await Promise.race([exited, delay(5000)]);
    }
    await db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      await tx.taskPlanRevision.deleteMany({ where: { task: { projectId } } });
      await tx.workloadAudit.deleteMany({ where: { actorId: { in: users }, entityType: { in: ["TASK_STEPS", "TASK_STEP_TEMPLATE"] } } });
      await tx.timelineAudit.deleteMany({ where: { projectId } });
      await tx.project.deleteMany({ where: { id: projectId, ownerId } });
      await tx.taskStepTemplate.deleteMany({ where: { ownerId } });
      await tx.timelineTemplate.deleteMany({ where: { ownerId } });
      await tx.sourceBinding.deleteMany({ where: { programId, sourceId: projectId } });
      await tx.workloadProgram.deleteMany({ where: { id: programId } });
      await tx.revisionBootstrapRun.deleteMany({ where: { id: bootstrapId, sourceCommit: bootstrapId } });
      await tx.user.deleteMany({ where: { id: { in: users } } });
    });
    const fingerprintEqual = JSON.stringify(await fingerprintWorkloadDatabase(db)) === JSON.stringify(before);
    const report = { passed: !errors.length && fingerprintEqual, database: WORKLOAD_TEST_DATABASE, fingerprintEqual, cases, checks, errors };
    await writeFile(join(output, "report.json"), JSON.stringify(report, null, 2) + "\n");
    const artifacts = ["report.json", ...checks.map(({ screenshot }) => screenshot)];
    const manifest: Record<string, string> = {};
    for (const name of artifacts) manifest[name] = createHash("sha256").update(await readFile(join(output, name))).digest("hex");
    await writeFile(join(output, "browser-sha256.json"), JSON.stringify(manifest, null, 2) + "\n");
    assert.ok(fingerprintEqual, "Browser fixture changed nonfixture data");
  } finally {
    log.end();
    await db.$disconnect();
  }
}
