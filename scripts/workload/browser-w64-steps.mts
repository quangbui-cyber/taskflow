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
import { calculateWorkload } from "../../lib/workload/engine";
import { loadCompanyWorkloadInputs } from "../../lib/workload/loadData";
import { recordNewTaskRevisionsTx } from "../../lib/workload/revisionBootstrap";
import { addDays, diffDays, formatRange, startOfMonth, todayVN } from "../../lib/workload/timelineDates";
import {
  assertWorkloadDatabaseIdentity, assertWorkloadTestDatabaseUrl, createWorkloadTestDb,
  redactWorkloadDatabaseCredentials, workloadTestEnvironment, WORKLOAD_TEST_DATABASE,
} from "../../tests/helpers/workloadTestDb";

type BrowserDialog = { message(): string; accept(): Promise<void>; dismiss(): Promise<void> };

const output = resolve(process.env.WORKLOAD_W64_EVIDENCE_DIR ?? ".codex-tmp/w64-browser");
await mkdir(output, { recursive: true });
const modulePath = process.env.WORKLOAD_PLAYWRIGHT_MODULE ?? ".codex-tmp/wl-browser-tools/node_modules/playwright/index.mjs";
const { chromium } = await import(pathToFileURL(resolve(modulePath)).href);
const url = assertWorkloadTestDatabaseUrl(process.env.WORKLOAD_TEST_DATABASE_URL);
const db = await createWorkloadTestDb(url);
const secret = randomBytes(32).toString("hex");
const password = randomBytes(24).toString("hex");
const cronSecret = randomBytes(32).toString("hex");
const bootstrapId = randomUUID();
const lockId = randomUUID();
const date = todayVN();
const previousDay = addDays(startOfMonth(date), -1);
const activeStart = addDays(date, 1);
const activeEnd = addDays(date, 4);
const startOfPriorMonth = new Date(startOfMonth(previousDay));
const shortId = bootstrapId.slice(0, 6);
const oldFlags = Object.fromEntries(["WORKLOAD_ENABLED", "WORKLOAD_PLANNING_ENABLED"].map((name) => [name, process.env[name]]));
process.env.WORKLOAD_ENABLED = "true";
process.env.WORKLOAD_PLANNING_ENABLED = "true";
const fixtures = [1280, 390].map((width) => ({
  width, admin: randomUUID(), lead: randomUUID(), other: randomUUID(), project: randomUUID(), secondProject: randomUUID(), program: randomUUID(),
  role: "Sản xuất " + width + " " + shortId, unassignedRole: "Hiện trường " + width + " " + shortId,
  effortType: "WL57_" + width + "_" + shortId,
}));
const userIds = fixtures.flatMap(({ admin, lead, other }) => [admin, lead, other]);
const projectIds = fixtures.flatMap(({ project, secondProject }) => [project, secondProject]);
const programIds = fixtures.map(({ program }) => program);
const roleNames = fixtures.flatMap(({ role, unassignedRole }) => [role, unassignedRole]);
const effortTypes = fixtures.map(({ effortType }) => effortType);
const errors: string[] = [];
const checks: { name: string; width: number; status: number; scrollWidth: number; screenshot: string }[] = [];
const observations: { width: number; name: string }[] = [];
const servers: ReturnType<typeof spawn>[] = [];
const log = createWriteStream(join(output, "browser-process.log"));
const before = await fingerprintWorkloadDatabase(db);
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
let fixtureLock = false;

async function eventually<T>(fn: () => Promise<T>, ready: (value: T) => boolean, label: string) {
  for (let i = 0; i < 100; i++) {
    const value = await fn();
    if (ready(value)) return value;
    await delay(150);
  }
  throw new Error("Timed out: " + label);
}

async function listen(planning: boolean) {
  const listener = createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const address = listener.address();
  assert.ok(address && typeof address !== "string");
  await new Promise<void>((done) => listener.close(() => done()));
  const base = "http://127.0.0.1:" + address.port;
  const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(address.port)], {
    env: {
      ...workloadTestEnvironment(process.env, url), NODE_ENV: "production", SESSION_SECRET: secret, CRON_SECRET: cronSecret,
      CRM_ENABLED: "false", WORKLOAD_ENABLED: "true", WORKLOAD_PLANNING_ENABLED: String(planning), WORKLOAD_DATA_SOURCE: "db",
      CREATIVE_ENABLED: "false", MEETINGS_ENABLED: "false", NEXT_TELEMETRY_DISABLED: "1",
    },
    windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
  });
  servers.push(server);
  for (const stream of [server.stdout, server.stderr]) stream?.setEncoding("utf8").on("data", (chunk: string) =>
    log.write(redactWorkloadDatabaseCredentials(chunk, url).replaceAll(secret, "[redacted]").replaceAll(cronSecret, "[redacted]")));
  await eventually(() => fetch(base + "/login").then((response) => response.ok, () => false), Boolean, "Next local");
  return base;
}

async function seedFixture(f: typeof fixtures[number], passwordHash: string) {
  return db.$transaction(async (tx) => {
    await assertWorkloadDatabaseIdentity(tx);
    const users = [f.admin, f.lead, f.other];
    await tx.user.createMany({ data: users.map((id, index) => ({
      id, email: id + "@test.invalid", name: ["W64 Admin", "W64 PIC", "W64 Khác"][index],
      passwordHash, role: id === f.admin ? "ADMIN" : "MEMBER", createdAt: new Date(previousDay),
    })) });
    for (const [index, projectId] of [f.project, f.secondProject].entries()) {
      await tx.project.create({ data: {
        id: projectId, ownerId: f.admin, name: "WL57 " + f.width + " dự án " + (index + 1), category: "INTERNAL",
        executionStartAt: new Date(activeStart), members: { create: users.map((userId) => ({ userId })) },
      } });
      await tx.workCalendarVersion.create({ data: {
        projectId, effectiveFrom: new Date(previousDay), weekdays: [1, 2, 3, 4, 5, 6, 7], exceptions: [], version: 1,
      } });
    }
    await tx.workloadProgram.create({ data: { id: f.program, canonicalKey: "wl57:" + f.program } });
    await tx.sourceBinding.create({ data: {
      kind: "PROJECT", sourceId: f.project, programId: f.program, phase: "DELIVERY", layer: "CONFIRMED", effectiveFrom: new Date(previousDay),
    } });
    await tx.workloadStaffLevelHistory.createMany({ data: users.map((userId) => ({ userId, level: "AM", startsOn: new Date(previousDay) })) });
    await tx.effortTemplateVersion.create({ data: {
      programTypeCode: "GLOBAL", tier: "ANY", workTypeCode: f.effortType, role: "LEAD", intensity: "HEAVY",
      startsOn: new Date(previousDay), publishedAt: new Date(previousDay), hoursPerWorkingDay: 2,
    } });
    const group = await tx.taskTimelineGroup.create({ data: { projectId: f.project, kind: "PHASE", name: "Giai đoạn WL57", sortOrder: 1 } });
    await tx.taskTimelineGroup.create({ data: { projectId: f.project, kind: "PHASE", name: "Giai đoạn kế tiếp", sortOrder: 2 } });
    const task = (title: string, order: number, extra = {}) => tx.task.create({ data: {
      id: randomUUID(), projectId: f.project, creatorId: f.admin, assigneeId: f.admin, title, order, ...extra,
    } });
    const plan = { plannedStartOn: new Date(activeStart), plannedEndOn: new Date(activeEnd), dueDate: new Date(addDays(activeEnd, 10) + "T10:00:00Z") };
    const main = await task("Cha điều phối", 1, { ...plan, timelineGroupId: group.id, workTypeCode: f.effortType });
    const mine = await task("Bước của tôi", 1, { parentTaskId: main.id, timelineGroupId: group.id, assigneeId: f.lead });
    const second = await task("Bước thứ hai", 2, { parentTaskId: main.id, timelineGroupId: group.id, assigneeId: f.other });
    const template = await task("Thử áp mẫu", 4);
    const blocked = await task("Có phụ thuộc", 5, { timelineGroupId: group.id });
    const after = await task("Theo sau", 6, { timelineGroupId: group.id });
    const attach = await task("Việc gắn thử", 7);
    const same1 = await task("Hai việc trùng tên", 8, { dueDate: new Date(activeEnd + "T10:00:00Z"), assigneeId: f.lead });
    const same2 = await task("Hai việc trùng tên", 9, { dueDate: new Date(addDays(activeEnd, 2) + "T10:00:00Z"), assigneeId: f.other });
    const move = await task("Kéo việc", 4, { timelineGroupId: group.id });
    const target = await task("Cha đích", 7, { timelineGroupId: group.id });
    const targetChild = await task("Bước đích", 1, { parentTaskId: target.id, timelineGroupId: group.id });
    const shift = await task("Cha dời hạn", 12, { dueDate: new Date(activeEnd + "T10:00:00Z") });
    const shifting = await task("Bước chạm kỳ khoá", 1, {
      parentTaskId: shift.id, plannedStartOn: new Date(previousDay), plannedEndOn: new Date(activeEnd),
      dueDate: new Date(activeEnd + "T10:00:00Z"), createdAt: new Date(previousDay), assigneeId: f.other,
    });
    const close = await task("Cha đóng khi còn bước", 13, { assigneeId: f.other });
    const closeChild = await task("Bước còn mở", 1, { parentTaskId: close.id, assigneeId: f.lead });
    const doneParent = await task("Cha nhắc đóng", 14, { assigneeId: f.other });
    const doneChild = await task("Bước đóng cuối", 1, { parentTaskId: doneParent.id, assigneeId: f.lead });
    const lastParent = await task("Cha xong trên Gantt", 15);
    const lastChild = await task("Bước xong trên Gantt", 1, { parentTaskId: lastParent.id });
    const calendar = await tx.workCalendarVersion.findFirstOrThrow({ where: { projectId: f.project } });
    await tx.taskDependency.create({ data: { predecessorId: blocked.id, successorId: after.id, type: "FS",
      lagWorkingDays: 0, calendarVersionId: calendar.id } });
    const tasks = [main, mine, second, template, blocked, after, attach, same1, same2, move, target, targetChild, shift, shifting, close, closeChild, doneParent, doneChild, lastParent, lastChild];
    await recordNewTaskRevisionsTx(tx, tasks);
    await tx.taskPlanRevision.updateMany({ where: { taskId: main.id }, data: { participantsSnapshot: [{
      userId: f.admin, role: "LEAD", intensity: "HEAVY", templateOverrideId: null, overrideReason: null, intervals: [],
    }] } });
    const links = [[main, [mine, second]], [target, [targetChild]], [shift, [shifting]], [close, [closeChild]], [doneParent, [doneChild]], [lastParent, [lastChild]]] as const;
    for (const [parent, children] of links) {
      await tx.workloadAudit.create({ data: {
        actorId: f.admin, kind: "TASK_STEP_ADDED", entityType: "TASK_STEPS", entityId: parent.id, idempotencyKey: randomUUID(),
        after: { eventType: "STEP_ADDED", projectId: f.project, parentTaskId: parent.id, stepIds: children.map(({ id }) => id),
          effectiveOn: parent.id === shift.id ? previousDay : date, sequence: 1, shellFromBefore: null, shellFromAfter: null, openLockIds: [] },
      } });
    }
    await tx.task.update({ where: { id: shift.id }, data: { shellFrom: new Date(previousDay) } });
    await tx.workloadAudit.create({ data: {
      actorId: f.admin, kind: "TASK_STEP_SCHEDULED", entityType: "TASK_STEPS", entityId: shift.id, idempotencyKey: randomUUID(),
      after: { eventType: "STEP_SCHEDULED", projectId: f.project, parentTaskId: shift.id, stepIds: [shifting.id],
        effectiveOn: previousDay, sequence: 2, shellFromBefore: null, shellFromAfter: previousDay, openLockIds: [] },
    } });
    return { main, mine, second, template, blocked, after, attach, same1, same2, move, target, targetChild, shift, shifting, close, closeChild, doneParent, doneChild, lastParent, lastChild };
  }, { timeout: 30_000 });
}

try {
  const passwordHash = await bcrypt.hash(password, 10);
  await db.$transaction(async (tx) => {
    await assertWorkloadDatabaseIdentity(tx);
    await tx.revisionBootstrapRun.create({ data: {
      id: bootstrapId, sourceCommit: bootstrapId, cutoverAt: new Date(), status: "COMPLETE", checksum: "0".repeat(64),
      counts: { tasks: 0, revisions: 0, unplanned: 0, withAuditedStart: 0, withoutAuditedStart: 0 },
    } });
  });
  const seeded = await Promise.all(fixtures.map((fixture) => seedFixture(fixture, passwordHash)));
  await db.$transaction(async (tx) => {
    await assertWorkloadDatabaseIdentity(tx);
    if (!await tx.workloadPeriodLock.findUnique({ where: { month: startOfPriorMonth } })) {
      await tx.workloadAudit.create({ data: {
        id: lockId, actorId: fixtures[0].admin, kind: "PERIOD_LOCKED", entityType: "WORKLOAD_SETTINGS", entityId: previousDay.slice(0, 7),
        idempotencyKey: lockId, after: { month: previousDay.slice(0, 7), locked: true },
      } });
      await tx.workloadPeriodLock.create({ data: { month: startOfPriorMonth, reason: "WL57 fixture", openedAuditId: lockId } });
      fixtureLock = true;
    }
  });
  const base = await listen(false);
  const planningBase = await listen(true);
  browser = await chromium.launch({
    headless: true, executablePath: process.env.WORKLOAD_CHROMIUM_EXECUTABLE ??
      (process.platform === "win32" ? join(homedir(), "AppData/Local/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-win64/chrome-headless-shell.exe") : undefined),
  });
  const activeBrowser = browser;
  async function login(userId: string, width: number, address = base) {
    const context = await activeBrowser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce", timezoneId: "Asia/Ho_Chi_Minh" });
    const page = await context.newPage();
    page.setDefaultTimeout(12_000);
    page.on("pageerror", (error: Error) => errors.push(error.message));
    page.on("console", (message: { type(): string; text(): string }) => {
      if (message.type() === "error") errors.push(message.text());
    });
    assert.equal((await page.goto(address + "/login"))?.status(), 200);
    await page.locator("#email").fill(userId + "@test.invalid");
    await page.locator("#password").fill(password);
    await page.locator('form button[type="submit"]').click();
    await page.waitForURL((location: URL) => location.pathname !== "/login");
    return { context, page };
  }

  for (const [index, f] of fixtures.entries()) {
    const s = seeded[index];
    const { page, context } = await login(f.admin, f.width);
    const person = await login(f.lead, f.width);
    const other = await login(f.other, f.width);
    const project = base + "/projects/" + f.project;
    const gantt = project + "?view=gantt";
    const dialog = () => page.getByRole("dialog").first();
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const dbTask = (id: string) => db.task.findUniqueOrThrow({ where: { id } });
    const on = (value: Date | null) => value?.toISOString().slice(0, 10);
    const caseDone = (name: string) => {
      observations.push({ width: f.width, name });
      console.log("PASS " + f.width + " " + name);
    };
    const goto = async (path: string, current = page) => {
      const response = await current.goto(path, { waitUntil: "networkidle" });
      assert.equal(response?.status(), 200, path);
      return response!.status();
    };
    const reload = async () => {
      const response = await page.reload({ waitUntil: "networkidle" });
      assert.equal(response?.status(), 200);
    };
    const capture = async (name: string, current = page, status = 200) => {
      const scrollWidth: number = await current.evaluate(() => document.documentElement.scrollWidth);
      assert.ok(scrollWidth <= f.width, name + " overflow " + scrollWidth + " > " + f.width);
      const screenshot = name + "-" + f.width + ".png";
      await current.screenshot({ path: join(output, screenshot), fullPage: true });
      checks.push({ name, width: f.width, status, scrollWidth, screenshot });
    };
    const openTask = async (task: { id: string }) => {
      await goto(gantt + "&task=" + task.id);
      await dialog().getByRole("heading", { name: "Các bước" }).waitFor();
    };
    const status = async (task: { id: string }, label: string, expected: string) => {
      await openTask(task);
      await dialog().getByRole("button", { name: "Trạng thái", exact: true }).click();
      await page.getByRole("option", { name: label, exact: true }).click();
      await dialog().getByRole("button", { name: "Lưu thay đổi", exact: true }).click();
      await eventually(() => dbTask(task.id), (row) => row.status === expected, expected);
    };
    const plan = async (task: { id: string }, start: string, end: string, response?: "Không" | "Nới") => {
      await openTask(task);
      await dialog().getByLabel("Bắt đầu kế hoạch").fill(start);
      await dialog().getByLabel("Kết thúc kế hoạch").fill(end);
      await dialog().getByRole("button", { name: "Lưu lịch", exact: true }).click();
      if (response) {
        const prompt = page.getByRole("alertdialog", { name: "Nới khoảng ngày việc cha?" });
        await prompt.getByRole("button", { name: response, exact: true }).click();
        await prompt.waitFor({ state: "hidden" });
      }
      const saved = await eventually(() => dbTask(task.id), (row) => on(row.plannedStartOn) === start && on(row.plannedEndOn) === end, "plan " + task.id);
      return saved;
    };
    const row = (title: string) => page.getByRole("button", { name: title, exact: true }).locator("xpath=ancestor::div[contains(@class,'group/row')][1]");
    const rowCell = (title: string) => row(title).locator("[draggable]").first();
    const ganttBar = (title: string) => row(title).getByRole("button", { name: new RegExp("^" + title + ", ") });
    const roleSelector = (name: string) => page.getByLabel("Người giữ vai trò " + name, { exact: true });
    const openRoles = async () => {
      await button("Thêm hoặc quản lý thành viên").click();
      await page.getByRole("tab", { name: "Vai trò", exact: true }).click();
    };
    const extendStep = async (nextEnd: string, decision: "Không" | "Nới") => {
      if (f.width !== 1280) {
        await plan(s.mine, activeStart, nextEnd, decision);
        return;
      }
      await goto(gantt);
      const step = await dbTask(s.mine.id);
      const prevEnd = on(step.plannedEndOn)!;
      const bar = ganttBar(s.mine.title);
      await bar.scrollIntoViewIfNeeded();
      const box = await bar.boundingBox();
      assert.ok(box);
      const dayWidth = (box.width + 2) / (diffDays(activeStart, prevEnd) + 1);
      const x = box.x + box.width - 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dayWidth * diffDays(prevEnd, nextEnd), y, { steps: 6 });
      await page.mouse.up();
      await button("Lưu lịch mới").click();
      const prompt = page.getByRole("alertdialog", { name: "Nới khoảng ngày việc cha?" });
      await prompt.waitFor();
      assert.equal(await prompt.count(), 1);
      await prompt.getByRole("button", { name: decision, exact: true }).click();
      await prompt.waitFor({ state: "hidden" });
      await eventually(() => dbTask(s.mine.id), ({ plannedEndOn }) => on(plannedEndOn) === nextEnd, "drag step outside parent range");
    };

    try {
      const adminStatus = await goto(base + "/admin?tab=roles");
      for (const name of [f.role, f.unassignedRole]) {
        await page.getByRole("textbox", { name: "Thêm vai trò", exact: true }).fill(name);
        await button("Thêm").click();
        await page.getByRole("textbox", { name: "Tên vai trò " + name, exact: true }).waitFor();
      }
      const roleRows = await db.workRole.findMany({ where: { name: { in: [f.role, f.unassignedRole] } } });
      const roleId = roleRows.find(({ name }) => name === f.role)!.id;
      const emptyRoleId = roleRows.find(({ name }) => name === f.unassignedRole)!.id;
      assert.equal(roleRows.length, 2);
      await goto(base + "/admin?tab=roles", person.page);
      assert.equal(await person.page.getByRole("textbox", { name: "Thêm vai trò", exact: true }).count(), 0);
      await capture("role-catalog", page, adminStatus);
      caseDone("catalog-permissions");

      for (const [id, userId] of [[f.project, f.lead], [f.secondProject, f.other]]) {
        await goto(base + "/projects/" + id);
        assert.equal(await roleSelector(f.role).count(), 0);
        await openRoles();
        await roleSelector(f.role).selectOption(userId);
        await eventually(() => db.projectWorkRole.findFirst({ where: { projectId: id, roleId } }),
          (assignment) => assignment?.userId === userId, "role assignment");
        assert.equal(await roleSelector(f.unassignedRole).inputValue(), "");
      }
      await capture("project-roles");
      caseDone("project-role-assignments");

      await openTask(s.template);
      await dialog().getByRole("button", { name: "Template", exact: true }).click();
      await dialog().getByRole("button", { name: "Tạo template", exact: true }).click();
      const templateName = "W64 Mẫu " + f.width;
      await dialog().getByRole("textbox", { name: "Tên template việc" }).fill(templateName);
      await dialog().getByRole("button", { name: "Thêm bước", exact: true }).click();
      const titles = ["Chuẩn bị W64", "Kiểm tra W64", "Hiện trường W64"];
      for (const [i, title] of titles.entries()) {
        await dialog().getByRole("textbox", { name: "Tên bước", exact: true }).nth(i).fill(title);
        await dialog().getByLabel("Vai trò phụ trách", { exact: true }).nth(i).selectOption(i === 2 ? emptyRoleId : roleId);
      }
      await dialog().getByRole("button", { name: "Lưu template", exact: true }).click();
      await dialog().getByRole("radio", { name: new RegExp(templateName) }).click();
      const roleField = dialog().getByLabel("Người giữ vai trò " + f.role, { exact: true });
      const pick = (title: string) => dialog().getByLabel("PIC của bước " + title, { exact: true });
      assert.equal(await roleField.inputValue(), f.lead);
      assert.equal(await pick(titles[2]).inputValue(), "");
      assert.ok(await dialog().getByRole("button", { name: "Thêm 3 bước", exact: true }).isDisabled());
      await roleField.selectOption(f.other);
      assert.equal(await pick(titles[0]).inputValue(), f.other);
      assert.equal(await pick(titles[1]).inputValue(), f.other);
      await pick(titles[0]).selectOption(f.lead);
      assert.equal(await pick(titles[1]).inputValue(), f.other);
      await dialog().getByLabel("Người giữ vai trò " + f.unassignedRole, { exact: true }).selectOption(f.lead);
      await capture("template-roles");
      await dialog().getByRole("button", { name: "Thêm 3 bước", exact: true }).click();
      const applied = await eventually(() => db.task.findMany({ where: { parentTaskId: s.template.id }, orderBy: { order: "asc" } }),
        (rows) => rows.length === 3, "apply role template");
      assert.deepEqual(applied.map(({ assigneeId }) => assigneeId), [f.lead, f.other, f.lead]);
      await goto(project);
      await openRoles();
      assert.equal(await roleSelector(f.role).inputValue(), f.lead);
      assert.equal(await roleSelector(f.unassignedRole).inputValue(), "");
      caseDone("role-template-overrides");

      await goto(gantt);
      await ganttBar(s.main.title).waitFor();
      assert.match(await ganttBar(s.main.title).getAttribute("aria-label") ?? "", new RegExp(formatRange(activeStart, activeEnd)));
      assert.equal(await ganttBar(s.mine.title).count(), 0);
      await capture("parent-unscheduled-steps");
      caseDone("parent-with-unscheduled-steps");

      await db.task.update({ where: { id: s.mine.id }, data: { workTypeCode: f.effortType } });
      await plan(s.mine, activeStart, activeEnd);
      await db.taskPlanRevision.updateMany({ where: { taskId: s.mine.id, status: "APPLIED", validTo: null }, data: {
        participantsSnapshot: [{ userId: f.lead, role: "LEAD", intensity: "HEAVY", templateOverrideId: null, overrideReason: null, intervals: [] }],
      } });
      await goto(gantt);
      assert.match(await ganttBar(s.main.title).getAttribute("class") ?? "", /border-brand-500 bg-transparent/);
      if (f.width === 1280) {
        const bar = ganttBar(s.main.title);
        await bar.scrollIntoViewIfNeeded();
        const box = await bar.boundingBox();
        assert.ok(box);
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2 + (box.width + 2) / 4, box.y + box.height / 2, { steps: 6 });
        await page.mouse.up();
        await button("Lưu lịch mới").click();
        await eventually(() => dbTask(s.main.id), ({ parentDatesMode }) => parentDatesMode === "MANUAL", "drag parent to manual");
      } else {
        await plan(s.main, addDays(activeStart, 1), addDays(activeEnd, 1));
      }
      const firstOutside = addDays(activeEnd, 2);
      await extendStep(firstOutside, "Không");
      await goto(gantt);
      const endWarning = row(s.main.title).locator('[title="Có bước nằm ngoài khoảng ngày"]');
      await endWarning.waitFor({ state: f.width === 1280 ? "visible" : "attached" });
      assert.match(await endWarning.getAttribute("class") ?? "", /text-red-700/);
      const secondOutside = addDays(activeEnd, 3);
      await extendStep(secondOutside, "Nới");
      assert.equal(on((await dbTask(s.main.id)).plannedEndOn), secondOutside);
      await openTask(s.main);
      await dialog().getByRole("button", { name: "Lấy lại theo bước", exact: true }).click();
      await eventually(() => dbTask(s.main.id), ({ parentDatesMode }) => parentDatesMode === "AUTO", "rollup reset");
      await goto(gantt);
      await capture("parent-auto-rollup");
      // Kéo việc cha đang theo bước về đúng lịch lưu cũ vẫn phải hỏi lưu.
      await db.task.update({ where: { id: s.main.id }, data: { plannedStartOn: new Date(addDays(activeStart, 1)) } });
      await goto(gantt);
      await ganttBar(s.main.title).focus();
      await page.keyboard.press("Alt+ArrowRight");
      await button("Lưu lịch mới").waitFor();
      await page.keyboard.press("Escape");
      await button("Lưu lịch mới").waitFor({ state: "hidden" });
      caseDone("manual-parent-range-and-reset");

      const stt = async (title: string) => (await row(title).locator("div[draggable] > span").first().innerText()).trim();
      assert.equal(await stt(s.main.title), "1");
      assert.equal(await stt(s.mine.title), "1.1");
      await row(s.main.title).getByRole("button", { name: "Thu các bước", exact: true }).click();
      assert.equal(await row(s.mine.title).count(), 0);
      assert.ok(await ganttBar(s.main.title).count());
      await row(s.main.title).getByText("0/2", { exact: true }).waitFor();
      await button("Mở hết").click();
      await row(s.mine.title).waitFor();
      await button("Thu hết").click();
      await row(s.mine.title).waitFor({ state: "hidden" });
      await button("Mở hết").click();
      await page.getByLabel("Cấp công việc").selectOption("STEPS");
      assert.equal(await stt(s.mine.title), "1.1");
      await reload();
      await eventually(() => page.getByLabel("Cấp công việc").inputValue(), (value) => value === "STEPS", "saved level");
      await goto(gantt, person.page);
      await person.page.getByLabel("Cấp công việc").selectOption("MINE");
      await person.page.getByRole("button", { name: s.mine.title, exact: true }).waitFor();
      assert.equal(await person.page.getByRole("button", { name: s.second.title, exact: true }).count(), 0);
      await page.getByLabel("Cấp công việc").selectOption("ALL");
      caseDone("gantt-numbering-preferences");

      await button("Thêm bước cho " + s.blocked.title).click();
      await page.getByRole("textbox", { name: "Tên bước mới" }).fill("Không thêm được");
      await page.getByRole("textbox", { name: "Tên bước mới" }).press("Enter");
      await page.getByRole("alert").filter({ hasText: "Phụ thuộc Có phụ thuộc → Theo sau" }).waitFor();
      assert.equal(await db.task.count({ where: { parentTaskId: s.blocked.id } }), 0);
      await button("Cấu trúc kế hoạch").click();
      await button("Phụ thuộc").click();
      for (const label of ["Việc trước", "Việc sau"]) {
        assert.equal(await page.getByLabel(label, { exact: true }).locator("option").filter({ hasText: s.main.title }).count(), 0);
      }
      await capture("structure-blockers");
      caseDone("dependency-structural-guards");

      await openTask(s.attach);
      await dialog().getByRole("button", { name: "Thuộc việc", exact: true }).click();
      const parentSelect = dialog().getByLabel("Thuộc việc", { exact: true });
      const sameNames = await parentSelect.locator("option").filter({ hasText: s.same1.title }).allTextContents();
      assert.equal(sameNames.length, 2);
      assert.ok(sameNames.some((text: string) => text.includes("W64 PIC") && text.includes("hạn")));
      assert.ok(sameNames.some((text: string) => text.includes("W64 Khác") && text.includes("hạn")));
      await capture("attach-parent-options");
      await parentSelect.selectOption(s.same2.id);
      await eventually(() => dbTask(s.attach.id), ({ parentTaskId }) => parentTaskId === s.same2.id, "attach dialog");
      await dialog().getByRole("button", { name: "Tách khỏi việc cha", exact: true }).click();
      await eventually(() => dbTask(s.attach.id), ({ parentTaskId }) => parentTaskId === null, "detach dialog");
      caseDone("dialog-parent-options");

      if (f.width === 1280) {
        const dragRow = async (from: string, target: ReturnType<typeof rowCell>, y = 12) => {
          const source = rowCell(from);
          await eventually(() => source.getAttribute("draggable"), (value) => value === "true", "draggable " + from);
          const captureDrag = await page.evaluateHandle(`(() => {
            const events = [];
            const watch = (event) => {
              const element = event.target;
              events.push(event.type + " " + (element.closest("div.sticky")?.textContent ?? "").trim().slice(0, 72));
              if (event.type === "dragend") for (const type of types) document.removeEventListener(type, watch, true);
            };
            const types = ["dragstart", "dragenter", "drop", "dragend"];
            for (const type of types) document.addEventListener(type, watch, true);
            return events;
          })()`);
          await source.scrollIntoViewIfNeeded();
          await target.scrollIntoViewIfNeeded();
          const fromHandle = await source.elementHandle();
          const toHandle = await target.elementHandle();
          await page.evaluate(({ first, last }: { first: Element; last: Element }) => {
            const scroller = first.closest('[data-testid="project-timeline"]') as HTMLElement;
            const a = first.getBoundingClientRect();
            const b = last.getBoundingClientRect();
            const bounds = scroller.getBoundingClientRect();
            const top = Math.max(bounds.top + 52, 0);
            const bottom = Math.min(bounds.bottom, window.innerHeight);
            const start = Math.min(a.top, b.top);
            const end = Math.max(a.bottom, b.bottom);
            if (end > bottom) scroller.scrollTop += end - bottom + 4;
            else if (start < top) scroller.scrollTop -= top - start + 4;
          }, { first: fromHandle, last: toHandle });
          const [a, b] = await Promise.all([source.boundingBox(), target.boundingBox()]);
          assert.ok(a && b);
          const sourceHit = await fromHandle.evaluate((element: Element, point: { x: number; y: number }) => element.contains(document.elementFromPoint(point.x, point.y)),
            { x: a.x + 12, y: a.y + 16 });
          const targetHit = await toHandle.evaluate((element: Element, point: { x: number; y: number }) => element.contains(document.elementFromPoint(point.x, point.y)),
            { x: b.x + 38, y: b.y + y });
          assert.ok(sourceHit && targetHit, "Drag rows must both be visible: " + JSON.stringify({ from, a, b, sourceHit, targetHit }));
          await page.mouse.move(a.x + 12, a.y + 16);
          await page.mouse.down();
          await page.mouse.move(a.x + 24, a.y + 16, { steps: 4 });
          await page.mouse.move(b.x + 38, b.y + y, { steps: 16 });
          await page.mouse.move(b.x + 39, b.y + y);
          await page.mouse.up();
          await fromHandle.dispose();
          await toHandle.dispose();
          console.log("DRAG " + from + " " + JSON.stringify(await captureDrag.jsonValue()));
          await captureDrag.dispose();
        };
        await goto(gantt);
        await dragRow(s.move.title, rowCell(s.main.title));
        await eventually(() => dbTask(s.move.id), ({ parentTaskId }) => parentTaskId === s.main.id, "attach by drag");
        await reload();
        const groupCell = page.getByText("Giai đoạn kế tiếp", { exact: true }).locator("xpath=ancestor::div[contains(@class,'sticky')][1]");
        await dragRow(s.move.title, groupCell);
        await eventually(() => dbTask(s.move.id), ({ parentTaskId }) => parentTaskId === null, "detach by drag");
        const nextGroup = await db.taskTimelineGroup.findFirstOrThrow({ where: { projectId: f.project, name: "Giai đoạn kế tiếp" } });
        assert.equal((await dbTask(s.move.id)).timelineGroupId, nextGroup.id);
        await reload();
        await dragRow(s.second.title, rowCell(s.mine.title), 3);
        await eventually(() => dbTask(s.second.id), ({ order }) => order === 1, "reorder by drag");
        await reload();
        assert.equal(await stt(s.second.title), "1.1");
        assert.equal(await stt(s.mine.title), "1.2");
        await dragRow(s.second.title, rowCell(s.targetChild.title), 3);
        await eventually(() => dbTask(s.second.id), ({ parentTaskId, order }) => parentTaskId === s.target.id && order === 1, "move to different parent");
        await reload();
        await dragRow(s.move.title, rowCell(s.blocked.title));
        await row(s.move.title).getByRole("alert").filter({ hasText: "Phụ thuộc Có phụ thuộc → Theo sau" }).waitFor();
        assert.equal((await dbTask(s.move.id)).parentTaskId, null);
        await capture("gantt-structure-drag");
        caseDone("gantt-drag-attach-detach-reorder");
      }

      await openTask(s.shift);
      await dialog().getByRole("button", { name: "Hạn cam kết", exact: true }).click();
      const picker = page.getByRole("dialog", { name: "Chọn hạn chót" });
      const newDue = addDays(activeEnd, 3);
      await picker.locator("[data-date]").first().waitFor();
      if (await picker.locator('[data-date="' + newDue + '"]').count() === 0) {
        await picker.getByRole("button", { name: "Tháng sau", exact: true }).click();
      }
      await picker.locator('[data-date="' + newDue + '"]').click();
      await picker.getByRole("button", { name: "Áp dụng", exact: true }).click();
      await dialog().getByRole("button", { name: "Lưu thay đổi", exact: true }).click();
      const ask = page.getByRole("group", { name: "Dời các bước theo hạn mới" });
      await ask.getByRole("button", { name: "Dời bước", exact: true }).click();
      const shiftPreview = page.getByRole("dialog", { name: "Dời các bước", exact: true });
      await shiftPreview.getByText(/Chạm kỳ đã khoá/).waitFor();
      await capture("shift-preview");
      await shiftPreview.getByRole("button", { name: "Xác nhận dời", exact: true }).click();
      await eventually(() => dbTask(s.shifting.id), (task) => on(task.plannedEndOn) === newDue && on(task.dueDate) === newDue, "shift applied");
      assert.equal(on((await dbTask(s.shift.id)).dueDate), newDue);
      await shiftPreview.waitFor({ state: "hidden" });
      await page.getByText("Đã lưu thay đổi task.", { exact: true }).waitFor();
      caseDone("step-shift-preview-lock-and-apply");

      await status(s.doneChild, "Hoàn thành", "DONE");
      await openTask(s.doneParent);
      const closePrompt = dialog().getByRole("group", { name: "Đóng việc cha", exact: true });
      await closePrompt.getByText("Đóng việc cha?", { exact: true }).waitFor();
      assert.notEqual((await dbTask(s.doneParent.id)).status, "DONE");
      await capture("close-parent");
      await closePrompt.getByRole("button", { name: "Để sau", exact: true }).click();
      await closePrompt.waitFor({ state: "hidden" });
      if (f.width === 1280) {
        await goto(gantt);
        // Menu đóng khi khung cuộn, nên cuộn tới dòng xong mới bấm.
        await button("Đổi trạng thái cho " + s.lastChild.title).scrollIntoViewIfNeeded();
        await delay(300);
        await button("Đổi trạng thái cho " + s.lastChild.title).click();
        await page.getByRole("option", { name: "Hoàn thành", exact: true }).click();
        const ganttPrompt = page.getByRole("group", { name: "Đóng việc cha", exact: true });
        await ganttPrompt.getByText(s.lastParent.title).waitFor();
        await eventually(() => dbTask(s.lastChild.id), (task) => task.status === "DONE", "last step done on Gantt");
        assert.notEqual((await dbTask(s.lastParent.id)).status, "DONE");
        await capture("gantt-close-parent");
        await ganttPrompt.getByRole("button", { name: "Đóng", exact: true }).click();
        await eventually(() => dbTask(s.lastParent.id), (task) => task.status === "DONE", "close parent on Gantt");
        await page.getByLabel("Lọc theo trạng thái").selectOption("OPEN");
        await reload();
        await eventually(() => page.getByLabel("Lọc theo trạng thái").inputValue(), (value) => value === "OPEN", "saved status filter");
        await page.getByLabel("Lọc theo trạng thái").selectOption("ALL");
        caseDone("gantt-close-prompt-and-saved-filter");
      }
      const warnText = "Còn 1 bước chưa xong. Vẫn đóng việc này?";
      if (f.width === 1280) {
        await goto(project);
        const card = page.locator('[data-rfd-draggable-id="' + s.close.id + '"]');
        const doneLane = page.locator('[data-rfd-droppable-id="DONE"]');
        for (const accept of [false, true]) {
          await card.scrollIntoViewIfNeeded();
          const [box, destination] = await Promise.all([card.boundingBox(), doneLane.boundingBox()]);
          assert.ok(box && destination);
          const handled = page.waitForEvent("dialog").then(async (confirmation: BrowserDialog) => {
            assert.equal(confirmation.message(), warnText);
            await (accept ? confirmation.accept() : confirmation.dismiss());
          });
          await page.mouse.move(box.x + 15, box.y + 18);
          await page.mouse.down();
          await page.mouse.move(box.x + 31, box.y + 20, { steps: 3 });
          await page.mouse.move(destination.x + 30, Math.max(destination.y + 12, 50), { steps: 12 });
          await page.mouse.up();
          await handled;
          if (!accept) {
            assert.notEqual((await dbTask(s.close.id)).status, "DONE");
            await reload();
          }
        }
      } else {
        await openTask(s.close);
        await dialog().getByRole("button", { name: "Trạng thái", exact: true }).click();
        await page.getByRole("option", { name: "Hoàn thành", exact: true }).click();
        for (const accept of [false, true]) {
          const handled = page.waitForEvent("dialog").then(async (confirmation: BrowserDialog) => {
            assert.equal(confirmation.message(), warnText);
            await (accept ? confirmation.accept() : confirmation.dismiss());
          });
          await dialog().getByRole("button", { name: "Lưu thay đổi", exact: true }).click();
          await handled;
          if (!accept) assert.notEqual((await dbTask(s.close.id)).status, "DONE");
        }
      }
      await eventually(() => dbTask(s.close.id), (task) => task.status === "DONE", "parent close accepted");
      assert.notEqual((await dbTask(s.closeChild.id)).status, "DONE");
      caseDone("parent-close-warning-and-prompt");

      if (f.width === 1280) {
        const approval = await login(f.admin, f.width, planningBase);
        try {
          const p = approval.page;
          const named = (name: string) => p.getByRole("button", { name, exact: true });
          const cell = (title: string) => named(title).locator("xpath=ancestor::div[@draggable][1]");
          const stageB = planningBase + "/projects/" + f.project + "?view=gantt";
          await goto(stageB, p);
          await named("Cấu trúc kế hoạch").click();
          const structure = p.getByRole("dialog", { name: "Cấu trúc kế hoạch", exact: true });
          await structure.getByLabel("Tên giai đoạn hoặc mảng mới").fill("Giai đoạn khi cần duyệt");
          await structure.getByRole("button", { name: "Thêm", exact: true }).click();
          const phaseName = structure.getByLabel("Tên giai đoạn Giai đoạn khi cần duyệt", { exact: true });
          await phaseName.fill("Giai đoạn đã đổi tên");
          await phaseName.press("Tab");
          await eventually(() => db.taskTimelineGroup.count({ where: { projectId: f.project, name: "Giai đoạn đã đổi tên" } }), (count) => count === 1, "add and rename phase with approval on");
          assert.equal(await structure.getByRole("button", { name: /^Xoá / }).count(), 0);
          assert.equal(await structure.getByRole("button", { name: "Mốc", exact: true }).count(), 0);
          await capture("approval-phases", p);
          await structure.getByRole("button", { name: "Đóng", exact: true }).click();
          await cell(s.template.title).hover();
          await named("Thêm bước cho " + s.template.title).click();
          const stepInput = p.getByRole("textbox", { name: "Tên bước mới" });
          await stepInput.fill("Bước khi cần duyệt");
          await stepInput.press("Enter");
          await eventually(() => db.task.count({ where: { parentTaskId: s.template.id, title: "Bước khi cần duyệt" } }), (count) => count === 1, "add step with approval on");
          await eventually(() => stepInput.inputValue(), (value) => value === "", "step input cleared");
          await stepInput.blur();
          await stepInput.waitFor({ state: "hidden" });
          await named("Thêm việc vào Giai đoạn WL57").click();
          await p.getByLabel("Tên việc mới").fill("Việc trong giai đoạn");
          await p.getByLabel("Tên việc mới").press("Enter");
          const added = await eventually(() => db.task.findFirst({ where: { projectId: f.project, title: "Việc trong giai đoạn" } }), Boolean, "add task with approval on");
          assert.equal(added!.timelineGroupId, (await dbTask(s.blocked.id)).timelineGroupId);
          await goto(stageB, p);
          assert.equal((await dbTask(s.same1.id)).parentTaskId, null);
          await cell("Việc trong giai đoạn").dragTo(cell(s.main.title), { sourcePosition: { x: 12, y: 16 }, targetPosition: { x: 38, y: 12 } });
          await eventually(() => dbTask(added!.id), ({ parentTaskId }) => parentTaskId === s.main.id, "attach by drag with approval on");
          await capture("approval-gantt-steps", p);

          await goto(stageB + "&task=" + s.shift.id, p);
          const box = p.getByRole("dialog").first();
          await box.getByRole("heading", { name: "Các bước" }).waitFor();
          await box.getByRole("button", { name: "Hạn cam kết", exact: true }).click();
          const calendar = p.getByRole("dialog", { name: "Chọn hạn chót" });
          const later = addDays(newDue, 1);
          await calendar.locator("[data-date]").first().waitFor();
          if (await calendar.locator('[data-date="' + later + '"]').count() === 0) {
            await calendar.getByRole("button", { name: "Tháng sau", exact: true }).click();
          }
          await calendar.locator('[data-date="' + later + '"]').click();
          await calendar.getByRole("button", { name: "Áp dụng", exact: true }).click();
          await box.getByRole("button", { name: "Lưu thay đổi", exact: true }).click();
          await p.getByRole("group", { name: "Dời các bước theo hạn mới" }).getByRole("button", { name: "Dời bước", exact: true }).click();
          const gated = p.getByRole("dialog", { name: "Dời các bước", exact: true });
          await gated.getByText("Lịch các bước cần đổi qua đề xuất kế hoạch", { exact: true }).waitFor();
          assert.ok(await gated.getByRole("button", { name: "Xác nhận dời", exact: true }).isDisabled());
          await capture("approval-shift-preview", p);
          assert.equal(on((await dbTask(s.shift.id)).dueDate), newDue);
        } finally {
          await approval.context.close();
        }
        caseDone("steps-stay-editable-when-plans-need-approval");
      }

      const balance = await login(f.admin, f.width, planningBase);
      try {
        const result = await loadCompanyWorkloadInputs(db, { id: f.admin }, {
          from: activeStart, to: activeStart, asOf: new Date(), programIds: [f.program], prepareOfficial: false,
        });
        assert.ok(result.ok);
        const related = result.taskDays.filter(({ taskId, planned }) => planned && (taskId === s.main.id || taskId === s.mine.id));
        assert.deepEqual(related.map(({ taskId }) => taskId), [s.mine.id]);
        const hours = calculateWorkload(result).coverageCells.flatMap(({ userId, efforts }) =>
          efforts.filter(({ taskId }) => taskId === s.main.id || taskId === s.mine.id).map(({ hours }) => [userId, hours]));
        assert.deepEqual(hours, [[f.lead, 2]]);
        await goto(planningBase + "/workload/balance?month=" + activeStart.slice(0, 7), balance.page);
        await balance.page.getByRole("heading", { name: "Cân tải", exact: true }).waitFor();
        await balance.page.getByRole("button", { name: "Người × tháng", exact: true }).click();
        await capture("person-balance", balance.page);
      } finally {
        await balance.context.close();
      }
      caseDone("person-balance-without-double-load");

      await goto(base + "/tasks", person.page);
      await person.page.locator('a[href="/notifications"]:visible').first().click();
      await person.page.waitForURL(base + "/notifications");
      await person.page.getByText("Bạn được giao bước “Chuẩn bị W64” của việc “Thử áp mẫu”", { exact: true }).first().waitFor();
      await goto(base + "/tasks", other.page);
      await other.page.locator('a[href="/notifications"]:visible').first().click();
      await other.page.waitForURL(base + "/notifications");
      await other.page.getByText("Mọi bước của “Cha nhắc đóng” đã xong. Đóng việc cha?", { exact: true }).first().waitFor();
      await capture("step-notification-bell", other.page);
      caseDone("step-notification-bell");
    } finally {
      await Promise.all([context.close(), person.context.close(), other.context.close()]);
    }
  }
  assert.deepEqual(errors, []);
} catch (error) {
  errors.push(redactWorkloadDatabaseCredentials(error instanceof Error ? error.stack ?? error.message : String(error), url));
  throw error;
} finally {
  try {
    await browser?.close();
    for (const server of servers) {
      if (!server.pid || server.exitCode !== null || server.signalCode !== null) continue;
      const exited = once(server, "exit");
      if (process.platform === "win32") {
        try { execFileSync("taskkill.exe", ["/PID", String(server.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }); }
        catch { server.kill(); }
      } else server.kill();
      await Promise.race([exited, delay(5000)]);
    }
    await db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      if (fixtureLock) {
        await tx.workloadPeriodLock.deleteMany({ where: { openedAuditId: lockId, month: startOfPriorMonth } });
      }
      await tx.workloadAudit.deleteMany({ where: { actorId: { in: userIds } } });
      await tx.timelineAudit.deleteMany({ where: { projectId: { in: projectIds } } });
      await tx.taskReviewTransition.deleteMany({ where: { task: { projectId: { in: projectIds } } } });
      const taskIds = (await tx.task.findMany({ where: { projectId: { in: projectIds } }, select: { id: true } })).map(({ id }) => id);
      await tx.taskPlanRevision.deleteMany({ where: { taskId: { in: taskIds } } });
      await tx.task.deleteMany({ where: { projectId: { in: projectIds }, parentTaskId: { not: null } } });
      await tx.taskStepTemplate.deleteMany({ where: { ownerId: { in: userIds } } });
      await tx.projectWorkRole.deleteMany({ where: { projectId: { in: projectIds } } });
      await tx.workRole.deleteMany({ where: { name: { in: roleNames } } });
      await tx.effortTemplateVersion.deleteMany({ where: { workTypeCode: { in: effortTypes } } });
      await tx.sourceBinding.deleteMany({ where: { programId: { in: programIds } } });
      await tx.workloadProgram.deleteMany({ where: { id: { in: programIds } } });
      await tx.project.deleteMany({ where: { id: { in: projectIds } } });
      await tx.workloadStaffLevelHistory.deleteMany({ where: { userId: { in: userIds } } });
      await tx.revisionBootstrapRun.deleteMany({ where: { id: bootstrapId, sourceCommit: bootstrapId } });
      await tx.user.deleteMany({ where: { id: { in: userIds } } });
    }, { timeout: 30_000 });
    const fingerprintEqual = JSON.stringify(await fingerprintWorkloadDatabase(db)) === JSON.stringify(before);
    const report = { passed: !errors.length && fingerprintEqual, database: WORKLOAD_TEST_DATABASE, mock: "0094031",
      fingerprintEqual, observations, checks, errors };
    await writeFile(join(output, "report.json"), JSON.stringify(report, null, 2) + "\n");
    const manifest: Record<string, string> = {};
    for (const name of ["report.json", ...checks.map(({ screenshot }) => screenshot)]) {
      manifest[name] = createHash("sha256").update(await readFile(join(output, name))).digest("hex");
    }
    await writeFile(join(output, "browser-sha256.json"), JSON.stringify(manifest, null, 2) + "\n");
    assert.ok(fingerprintEqual, "W-64 browser fixtures changed nonfixture data");
  } finally {
    log.end();
    await db.$disconnect();
    for (const [key, value] of Object.entries(oldFlags)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}
