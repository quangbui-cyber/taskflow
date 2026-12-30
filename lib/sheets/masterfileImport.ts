import { createHash, randomBytes } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { parseSpreadsheetUrl, SheetAccessError, type SheetGateway, type SheetTab } from "../googleSheets";
import { isValidActiveAssignee } from "../taskAccess";
import { MAX_TIMELINE_TASKS } from "../workload/dependencies";
import { recordNewTaskRevisionsTx } from "../workload/revisionBootstrap";
import type { ActionResult, ISODate } from "../workload/stageAContract";
import { projectTimelineAccess, stageADirectWritesEnabled, type TimelineActor, type TimelineTx } from "../workload/timelineAccess";
import { timelineForbidden } from "../workload/timelineService";
import {
  columnIndex, DEFAULT_COLUMN_MAP, matchPerson, newRowKey, normalizeColumnMap, parseMasterfile,
  type MasterfileColumnMap, type ParsedMasterfile, type ParsedTask, type ParseIssue,
} from "./masterfile";
import { appSide, groupSnapshot, sheetSide } from "./snapshot";

/**
 * Bước 1 đồng bộ Master File: xem trước rồi nhập một chiều sheet → Gantt.
 * Dòng đã có mã liên kết (đã nhập) được bỏ qua; bước sau mới cập nhật hai chiều.
 */

export type SheetImportInput = { projectId: string; url: string; tabGid?: number | null; columnMap?: Partial<MasterfileColumnMap> };
export type SheetApplyInput = SheetImportInput & { fingerprint: string; requestId: string };

export type SheetPreviewGroup = { ref: string; row: number; code: string; name: string; parentRef: string | null; state: "NEW" | "REUSE" | "LINKED" };
export type SheetPreviewTask = {
  ref: string; row: number; groupRef: string | null; title: string; partyLabel: string | null; isClient: boolean;
  personName: string | null; assigneeName: string | null; status: ParsedTask["status"];
  start: ISODate | null; end: ISODate | null; state: "NEW" | "LINKED";
};
export type SheetImportPreviewDTO = {
  spreadsheetId: string; spreadsheetTitle: string; tabs: { gid: number; title: string }[]; tabGid: number; tabTitle: string;
  columnMap: MasterfileColumnMap; linkedToProject: boolean;
  projectName: string | null; clientName: string | null; eventDate: ISODate | null; eventMilestoneExists: boolean;
  groups: SheetPreviewGroup[]; tasks: SheetPreviewTask[]; issues: ParseIssue[];
  counts: { newTasks: number; linkedTasks: number; newGroups: number; unassigned: number; clientTasks: number };
  fingerprint: string;
};

const invalid = { ok: false, code: "INVALID", message: "Link Google Sheet không hợp lệ" } as const;
const stale = { ok: false, code: "STALE", message: "Sheet hoặc dự án đã thay đổi. Hãy xem trước lại" } as const;
const unavailable = { ok: false, code: "UNAVAILABLE", message: "Chưa đọc được Google Sheet. Thử lại sau" } as const;
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const cleanName = (name: string) => name.trim().toLocaleLowerCase("vi");
const dbDate = (day: ISODate) => new Date(day + "T00:00:00.000Z");
/** Hạn cam kết lấy từ ngày kết thúc trên sheet, 17:00 giờ Việt Nam. */
const dueAt = (day: ISODate) => new Date(day + "T10:00:00.000Z");

type Plan = {
  parsed: ParsedMasterfile;
  preview: SheetImportPreviewDTO;
  tab: SheetTab;
  assignees: Map<string, string | null>; // task ref → userId
  reuseGroups: Map<string, string>; // group ref → existing group id
  linkId: string | null;
};

function chooseTab(tabs: SheetTab[], ...gids: (number | null | undefined)[]) {
  for (const gid of gids) {
    if (gid == null) continue;
    const tab = tabs.find((item) => item.gid === gid);
    if (tab) return tab;
  }
  return tabs.find((tab) => cleanName(tab.title) === "tasklist") ?? tabs[0] ?? null;
}

export type SheetSnapshot = {
  target: { spreadsheetId: string; gid: number | null };
  link: { id: string; spreadsheetId: string; sheetGid: number; sheetTitle: string } | null;
  title: string; tabs: SheetTab[]; tab: SheetTab; columnMap: MasterfileColumnMap; values: string[][];
};

/** Đọc sheet ngoài giao dịch DB: gọi Google có thể mất vài giây. */
export async function fetchSheet(db: PrismaClient, gateway: SheetGateway, input: SheetImportInput): Promise<ActionResult<SheetSnapshot>> {
  const target = typeof input.url === "string" ? parseSpreadsheetUrl(input.url) : null;
  if (!target || typeof input.projectId !== "string") return invalid;
  const link = await db.sheetLink.findUnique({ where: { projectId: input.projectId } });
  if (link && link.spreadsheetId !== target.spreadsheetId) {
    return { ok: false, code: "INVALID", message: "Dự án đã liên kết với một file Master File khác" };
  }
  const columnMap = normalizeColumnMap({ ...(link?.columnMap as object | null ?? {}), ...(input.columnMap ?? {}) });
  if (!columnMap) return { ok: false, code: "INVALID", message: "Mỗi thông tin cần một cột riêng, viết bằng chữ cột (A, B, ...)" };
  try {
    const meta = await gateway.meta(target.spreadsheetId);
    const tab = chooseTab(meta.tabs, input.tabGid, link?.sheetGid, target.gid);
    if (!tab) return { ok: false, code: "INVALID", message: "File không có tab nào" };
    if (link && link.sheetGid !== tab.gid) return { ok: false, code: "INVALID", message: `Dự án đã liên kết với tab "${link.sheetTitle}"` };
    const lastColumn = Math.max(...Object.values(columnMap).map(columnIndex), columnIndex("Z"));
    const values = await gateway.readValues(target.spreadsheetId, tab, columnLetter(lastColumn));
    return { ok: true, data: { target, link, title: meta.title, tabs: meta.tabs, tab, columnMap, values } };
  } catch (error) {
    if (error instanceof SheetAccessError) return { ok: false, code: "FORBIDDEN", message: error.message };
    return unavailable;
  }
}

async function buildPlan(
  tx: TimelineTx, actor: TimelineActor, input: SheetImportInput, sheet: SheetSnapshot,
): Promise<ActionResult<Plan>> {
  const { target, tab, columnMap, values } = sheet;
  const link = await tx.sheetLink.findUnique({ where: { projectId: input.projectId } });
  if ((link?.id ?? null) !== (sheet.link?.id ?? null)) return stale;
  const meta = { title: sheet.title, tabs: sheet.tabs };
  const parsed = parseMasterfile(values, columnMap);
  if (parsed.tasks.length > MAX_TIMELINE_TASKS) return { ok: false, code: "UNAVAILABLE", message: "Sheet vượt số việc xử lý được" };
  const issues = [...parsed.issues];
  const [rowLinks, groups, users, milestones] = await Promise.all([
    link ? tx.sheetRowLink.findMany({ where: { sheetLinkId: link.id } }) : Promise.resolve([]),
    tx.taskTimelineGroup.findMany({ where: { projectId: input.projectId }, orderBy: [{ sortOrder: "asc" }, { id: "asc" }] }),
    tx.user.findMany({ where: { isActive: true, deletedAt: null }, select: { id: true, name: true, email: true } }),
    tx.projectMilestone.findMany({ where: { projectId: input.projectId, isEventDay: true }, select: { onDate: true } }),
  ]);
  const linked = new Set(rowLinks.filter((row) => row.taskId || row.groupId).map((row) => `${row.kind}:${row.rowKey}`));
  const owner = { kind: "PROJECT" as const, id: input.projectId };

  const groupState = new Map<string, SheetPreviewGroup["state"]>();
  const reuseGroups = new Map<string, string>();
  const groupIdByRef = new Map<string, string>();
  for (const group of parsed.groups) {
    const linkedRow = group.key ? rowLinks.find((row) => row.kind === "GROUP" && row.rowKey === group.key && row.groupId) : undefined;
    if (linkedRow?.groupId) {
      groupState.set(group.ref, "LINKED");
      groupIdByRef.set(group.ref, linkedRow.groupId);
      continue;
    }
    const parentId = group.parentRef ? groupIdByRef.get(group.parentRef) ?? null : null;
    const existing = (group.parentRef && !parentId) ? undefined : groups.find((row) =>
      row.parentId === parentId && cleanName(row.name) === cleanName(group.name) &&
      ![...groupIdByRef.values()].includes(row.id) && !rowLinks.some((link) => link.groupId === row.id));
    if (existing) {
      groupState.set(group.ref, "REUSE");
      reuseGroups.set(group.ref, existing.id);
      groupIdByRef.set(group.ref, existing.id);
    } else groupState.set(group.ref, "NEW");
  }

  const assignees = new Map<string, string | null>();
  const memberCache = new Map<string, boolean>();
  const isMember = async (userId: string) => {
    if (!memberCache.has(userId)) memberCache.set(userId, await isValidActiveAssignee(tx, owner, userId));
    return memberCache.get(userId)!;
  };
  const tasks: SheetPreviewTask[] = [];
  for (const task of parsed.tasks) {
    const state = task.key && linked.has(`TASK:${task.key}`) ? "LINKED" : "NEW";
    let assigneeId: string | null = null;
    if (state === "NEW" && task.personName) {
      const user = matchPerson(task.personName, users);
      if (!user) issues.push({ row: task.row, level: "warning", message: `Không tìm thấy người tên "${task.personName}", việc chưa có người phụ trách.` });
      else if (!await isMember(user.id)) issues.push({ row: task.row, level: "warning", message: `${user.name} chưa là thành viên dự án, việc chưa có người phụ trách.` });
      else assigneeId = user.id;
    }
    // Việc phía khách cần một người nội bộ theo dõi (W-61): mặc định người nhập.
    if (state === "NEW" && task.executionParty === "CLIENT" && !assigneeId) assigneeId = actor.id;
    assignees.set(task.ref, assigneeId);
    tasks.push({
      ref: task.ref, row: task.row, groupRef: task.groupRef, title: task.title,
      partyLabel: task.executionParty === "CLIENT" ? task.externalPartyName : task.partyText,
      isClient: task.executionParty === "CLIENT", personName: task.personName,
      assigneeName: assigneeId ? users.find((user) => user.id === assigneeId)?.name ?? null : null,
      status: task.status, start: task.start, end: task.end, state,
    });
  }
  if (tasks.some((task) => task.state === "NEW" && task.isClient) && !await isMember(actor.id)) {
    return { ok: false, code: "FORBIDDEN", message: "Bạn cần là thành viên dự án để nhận theo dõi các việc phía khách" };
  }

  const fresh = tasks.filter((task) => task.state === "NEW");
  const eventMilestoneExists = !!parsed.eventDate && milestones.some((row) => row.onDate.toISOString().slice(0, 10) === parsed.eventDate);
  const body = {
    spreadsheetId: target.spreadsheetId, spreadsheetTitle: meta.title,
    tabs: meta.tabs.map(({ gid, title }) => ({ gid, title })), tabGid: tab.gid, tabTitle: tab.title,
    columnMap, linkedToProject: !!link,
    projectName: parsed.projectName, clientName: parsed.clientName, eventDate: parsed.eventDate, eventMilestoneExists,
    groups: parsed.groups.map((group) => ({ ref: group.ref, row: group.row, code: group.code, name: group.name, parentRef: group.parentRef, state: groupState.get(group.ref)! })),
    tasks, issues,
    counts: {
      newTasks: fresh.length, linkedTasks: tasks.length - fresh.length,
      newGroups: [...groupState.values()].filter((state) => state === "NEW").length,
      unassigned: fresh.filter((task) => !task.assigneeName).length, clientTasks: fresh.filter((task) => task.isClient).length,
    },
  };
  const fingerprint = hash([body, parsed.tasks.map((task) => [task.key, task.description]), parsed.groups.map((group) => group.key), groups.map((g) => [g.id, g.version])]);
  return { ok: true, data: { parsed, preview: { ...body, fingerprint }, tab, assignees, reuseGroups, linkId: link?.id ?? null } };
}

function columnLetter(index: number) {
  let n = index + 1, out = "";
  while (n > 0) { const r = (n - 1) % 26; out = String.fromCharCode(65 + r) + out; n = Math.floor((n - 1) / 26); }
  return out;
}

export async function previewSheetImport(
  db: PrismaClient, gateway: SheetGateway, actor: TimelineActor, input: SheetImportInput,
): Promise<ActionResult<SheetImportPreviewDTO>> {
  if (!stageADirectWritesEnabled()) return timelineForbidden;
  if (typeof input.projectId !== "string" || !await db.$transaction((tx) => projectTimelineAccess(tx, actor, input.projectId))) return timelineForbidden;
  const sheet = await fetchSheet(db, gateway, input);
  if (!sheet.ok) return sheet;
  return db.$transaction(async (tx) => {
    if (!await projectTimelineAccess(tx, actor, input.projectId)) return timelineForbidden;
    const plan = await buildPlan(tx, actor, input, sheet.data);
    return plan.ok ? { ok: true, data: plan.data.preview } : plan;
  }, { timeout: 30_000 });
}

export async function applySheetImport(
  db: PrismaClient, gateway: SheetGateway, actor: TimelineActor, input: SheetApplyInput,
  random: (size: number) => Uint8Array = randomBytes,
): Promise<ActionResult<{ createdTaskIds: string[]; createdGroups: number }>> {
  if (typeof input.requestId !== "string" || !/^[A-Za-z0-9_-]{12,128}$/.test(input.requestId) ||
      typeof input.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(input.fingerprint)) return invalid;
  if (!stageADirectWritesEnabled()) return timelineForbidden;
  const receiptKey = "sheet-import:" + hash([actor.id, input.projectId, input.requestId]);

  // Pha 1: đọc lại sheet, đối chiếu với bản đã xem trước, ghi mã liên kết vào cột khóa.
  if (typeof input.projectId !== "string" || !await db.$transaction((tx) => projectTimelineAccess(tx, actor, input.projectId))) return timelineForbidden;
  const prior = await db.timelineAudit.findUnique({ where: { idempotencyKey: receiptKey }, select: { after: true } });
  if (prior) return { ok: true, data: prior.after as { createdTaskIds: string[]; createdGroups: number } };
  const sheet = await fetchSheet(db, gateway, input);
  if (!sheet.ok) return sheet;
  const first = await db.$transaction(async (tx): Promise<ActionResult<Plan>> => {
    if (!await projectTimelineAccess(tx, actor, input.projectId)) return timelineForbidden;
    const plan = await buildPlan(tx, actor, input, sheet.data);
    if (!plan.ok) return plan;
    if (plan.data.preview.fingerprint !== input.fingerprint) return stale;
    if (!plan.data.preview.counts.newTasks && !plan.data.preview.counts.newGroups) {
      return { ok: false, code: "INVALID", message: "Không có việc mới để nhập" };
    }
    return { ok: true, data: plan.data };
  }, { timeout: 30_000 });
  if (!first.ok) return first;
  const { parsed, preview, tab, assignees, reuseGroups } = first.data;

  const keyByRow = new Map<number, string>();
  for (const item of [...parsed.groups, ...parsed.tasks]) if (item.key) keyByRow.set(item.row, item.key);
  const writes: { row: number; value: string }[] = [];
  for (const item of [...parsed.groups, ...parsed.tasks]) {
    if (keyByRow.has(item.row)) continue;
    const value = newRowKey(random);
    keyByRow.set(item.row, value);
    writes.push({ row: item.row, value });
  }
  try {
    await gateway.writeKeys(preview.spreadsheetId, tab, preview.columnMap.key, writes);
  } catch (error) {
    if (error instanceof SheetAccessError) return { ok: false, code: "FORBIDDEN", message: error.message };
    return { ok: false, code: "UNAVAILABLE", message: "Chưa ghi được mã liên kết vào sheet, chưa nhập gì. Thử lại sau" };
  }

  // Pha 2: tạo nhóm, việc, mốc và liên kết dòng trong một giao dịch.
  // Nếu pha này lỗi, mã đã ghi ở cột khóa vẫn vô hại: lần sau coi là dòng mới và dùng lại mã đó.
  const recheck = await fetchSheet(db, gateway, { ...input, tabGid: preview.tabGid, columnMap: preview.columnMap });
  if (!recheck.ok) return recheck;
  return db.$transaction(async (tx) => {
    if (!await projectTimelineAccess(tx, actor, input.projectId, true)) return timelineForbidden;
    const receipt = await tx.timelineAudit.findUnique({ where: { idempotencyKey: receiptKey }, select: { after: true } });
    if (receipt) return { ok: true, data: receipt.after as { createdTaskIds: string[]; createdGroups: number } };
    const check = await buildPlan(tx, actor, { ...input, tabGid: preview.tabGid, columnMap: preview.columnMap }, recheck.data);
    if (!check.ok) return check;
    // Sau khi ghi mã, chỉ cột khóa được phép khác: so các phần còn lại.
    const withoutKey = <T extends { key: string | null }>(item: T) => ({ ...item, key: null });
    const sameShape = (p: ParsedMasterfile) => hash([p.groups.map(withoutKey), p.tasks.map(withoutKey)]);
    if (sameShape(check.data.parsed) !== sameShape(parsed) ||
        check.data.parsed.tasks.some((task) => task.key !== keyByRow.get(task.row)) ||
        check.data.preview.counts.linkedTasks !== preview.counts.linkedTasks) return stale;

    const link = await tx.sheetLink.upsert({
      where: { projectId: input.projectId },
      create: {
        projectId: input.projectId, spreadsheetId: preview.spreadsheetId, sheetGid: tab.gid, spreadsheetTitle: preview.spreadsheetTitle,
        sheetTitle: tab.title, columnMap: preview.columnMap, createdById: actor.id, lastImportedAt: new Date(),
      },
      update: { spreadsheetTitle: preview.spreadsheetTitle, sheetTitle: tab.title, columnMap: preview.columnMap, lastImportedAt: new Date(), version: { increment: 1 } },
    });
    const existingGroups = await tx.taskTimelineGroup.findMany({ where: { projectId: input.projectId }, select: { sortOrder: true } });
    let sortOrder = Math.max(0, ...existingGroups.map((group) => group.sortOrder));
    const groupIds = new Map<string, string>();
    const rowLinks: Prisma.SheetRowLinkCreateManyInput[] = [];
    const linkedRows = await tx.sheetRowLink.findMany({ where: { sheetLinkId: link.id } });
    let createdGroups = 0;
    for (const group of parsed.groups) {
      const key = keyByRow.get(group.row)!;
      const already = linkedRows.find((row) => row.kind === "GROUP" && row.rowKey === key && row.groupId);
      if (already?.groupId) { groupIds.set(group.ref, already.groupId); continue; }
      const parentId = group.parentRef ? groupIds.get(group.parentRef) ?? null : null;
      let id = reuseGroups.get(group.ref);
      if (!id) {
        id = (await tx.taskTimelineGroup.create({ data: {
          projectId: input.projectId, parentId, name: group.name, kind: parentId ? "SCOPE" : "PHASE", sortOrder: ++sortOrder,
        } })).id;
        createdGroups++;
      }
      groupIds.set(group.ref, id);
      const stored = reuseGroups.get(group.ref) ? await tx.taskTimelineGroup.findUniqueOrThrow({ where: { id } }) : { name: group.name };
      rowLinks.push({
        sheetLinkId: link.id, rowKey: key, kind: "GROUP", groupId: id, lastSyncedHash: hash([group.code, group.name, group.parentRef]),
        snapshot: groupSnapshot(stored, group.name),
      });
    }

    const largest = await tx.task.aggregate({ where: { projectId: input.projectId }, _max: { order: true } });
    let order = largest._max.order ?? 0;
    const now = new Date();
    const created = [];
    for (const task of parsed.tasks) {
      const key = keyByRow.get(task.row)!;
      if (linkedRows.some((row) => row.kind === "TASK" && row.rowKey === key && row.taskId)) continue;
      const done = task.status === "DONE";
      const stored = await tx.task.create({ data: {
        title: task.title, description: task.description, status: task.status, priority: "MEDIUM",
        projectId: input.projectId, creatorId: actor.id, assigneeId: assignees.get(task.ref) ?? null, order: ++order,
        executionParty: task.executionParty, externalPartyName: task.externalPartyName,
        plannedStartOn: task.start ? dbDate(task.start) : null, plannedEndOn: task.end ? dbDate(task.end) : null,
        planningVersion: task.start ? 1 : 0, dueDate: task.end ? dueAt(task.end) : null,
        completedAt: done ? (task.end && dueAt(task.end) < now ? dueAt(task.end) : now) : null,
        timelineGroupId: task.groupRef ? groupIds.get(task.groupRef) ?? null : null,
      } });
      created.push(stored);
      rowLinks.push({
        sheetLinkId: link.id, rowKey: key, kind: "TASK", taskId: stored.id, lastSyncedHash: hash({ ...task, key: null, ref: null }),
        snapshot: { sheet: sheetSide(task, stored.assigneeId, stored.timelineGroupId), app: appSide(stored) },
      });
    }
    if (rowLinks.length) {
      const orphaned = linkedRows.filter((row) => !row.taskId && !row.groupId && rowLinks.some((next) => next.rowKey === row.rowKey && next.kind === row.kind));
      if (orphaned.length) await tx.sheetRowLink.deleteMany({ where: { id: { in: orphaned.map((row) => row.id) } } });
      await tx.sheetRowLink.createMany({ data: rowLinks });
    }
    await recordNewTaskRevisionsTx(tx, created);
    if (parsed.eventDate && !preview.eventMilestoneExists) {
      await tx.projectMilestone.create({ data: {
        projectId: input.projectId, title: "Ngày sự kiện", onDate: dbDate(parsed.eventDate), isEventDay: true, isFixed: true,
      } });
    }
    const result = { createdTaskIds: created.map((task) => task.id), createdGroups };
    await tx.timelineAudit.create({ data: {
      actorId: actor.id, projectId: input.projectId, kind: "SHEET_IMPORTED", idempotencyKey: receiptKey,
      after: { ...result, spreadsheetId: preview.spreadsheetId, sheetGid: tab.gid, fingerprint: input.fingerprint },
    } });
    return { ok: true, data: result };
  }, { timeout: 30_000 });
}

export { DEFAULT_COLUMN_MAP };
