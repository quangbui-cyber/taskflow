import { createHash } from "node:crypto";
import type { PrismaClient, SheetRowLink, Task } from "@prisma/client";
import type { SheetGateway } from "../googleSheets";
import { isValidActiveAssignee } from "../taskAccess";
import type { ActionResult } from "../workload/stageAContract";
import { projectTimelineAccess, stageADirectWritesEnabled } from "../workload/timelineAccess";
import { previewOrSaveTaskPlan, saveGroupStageA, timelineAudit } from "../workload/timelineService";
import { mutateTaskWithReview } from "../workload/taskReview";
import { matchPerson, parseMasterfile, type ParseIssue, type ParsedTask } from "./masterfile";
import { applySheetImport, fetchSheet, previewSheetImport } from "./masterfileImport";
import { appSide, fieldValue, isGroupSnapshot, isTaskSnapshot, sheetSide, TASK_FIELDS, type TaskSide, type TaskSnapshot } from "./snapshot";

/**
 * GS-08: đồng bộ sheet → app không cần Apps Script. Hỏi Drive file có đổi không, đổi thì:
 * 1) nhập dòng mới (dùng lại luồng nhập, có mã chống trùng), 2) so từng dòng đã liên kết với snapshot hai phía.
 * Một trường chỉ đổi ở sheet thì áp vào app; đổi ở cả hai nơi thì giữ bản app (GS-01). Dòng mất khỏi sheet chỉ bị đánh dấu (GS-02).
 * Mọi thay đổi đi qua đúng các hàm của app (mutateTaskWithReview, lưu lịch Stage A) nên giữ quyền, CAS và lịch sử.
 */

export type SheetSyncResult = {
  skipped: boolean;
  createdTaskIds: string[];
  updatedTasks: number;
  renamedGroups: number;
  conflicts: { row: number; message: string }[];
  missingRows: number;
  issues: ParseIssue[];
};

const notLinked = { ok: false, code: "NOT_FOUND", message: "Dự án chưa liên kết Google Sheet" } as const;
const forbidden = { ok: false, code: "FORBIDDEN", message: "Người bật liên kết không còn quyền sửa dự án" } as const;
const FIELD_LABELS: Record<(typeof TASK_FIELDS)[number], string> = {
  title: "tên việc", description: "chi tiết", status: "trạng thái", assigneeId: "người phụ trách", plan: "ngày", groupId: "nhóm",
};
const dueAt = (day: string) => new Date(day + "T10:00:00.000Z");

export async function syncSheetLink(
  db: PrismaClient, gateway: SheetGateway, input: { projectId: string; actorId?: string; force?: boolean },
): Promise<ActionResult<SheetSyncResult>> {
  const link = await db.sheetLink.findUnique({ where: { projectId: input.projectId } });
  if (!link) return notLinked;
  const actorId = input.actorId ?? link.createdById;
  if (!actorId || !stageADirectWritesEnabled() ||
      !await db.$transaction((tx) => projectTimelineAccess(tx, { id: actorId }, input.projectId))) {
    if (!input.actorId) await recordError(db, link.id, forbidden.message);
    return forbidden;
  }
  const actor = { id: actorId };
  const empty: SheetSyncResult = { skipped: true, createdTaskIds: [], updatedTasks: 0, renamedGroups: 0, conflicts: [], missingRows: 0, issues: [] };

  let modifiedTime: string;
  try {
    modifiedTime = await gateway.modifiedTime(link.spreadsheetId);
  } catch (error) {
    const message = error instanceof Error && error.name === "SheetAccessError" ? error.message : "Chưa đọc được Google Sheet";
    await recordError(db, link.id, message);
    return { ok: false, code: "UNAVAILABLE", message };
  }
  if (!input.force && link.lastModifiedTime === modifiedTime) {
    await db.sheetLink.update({ where: { id: link.id }, data: { lastSyncedAt: new Date(), lastSyncError: null } });
    return { ok: true, data: empty };
  }

  const url = `https://docs.google.com/spreadsheets/d/${link.spreadsheetId}/edit#gid=${link.sheetGid}`;
  const result: SheetSyncResult = { ...empty, skipped: false };

  // 1) Dòng mới: xem trước rồi nhập, mã yêu cầu theo modifiedTime để hai lần chạy song song không nhập trùng.
  const preview = await previewSheetImport(db, gateway, actor, { projectId: input.projectId, url });
  if (!preview.ok) return fail(db, link.id, preview);
  if (preview.data.counts.newTasks || preview.data.counts.newGroups) {
    const requestId = "sync-" + createHash("sha256").update(link.id + modifiedTime).digest("hex").slice(0, 40);
    const applied = await applySheetImport(db, gateway, actor, {
      projectId: input.projectId, url, fingerprint: preview.data.fingerprint, requestId,
    });
    if (!applied.ok) return fail(db, link.id, applied);
    result.createdTaskIds = applied.data.createdTaskIds;
  }

  // 2) Dòng đã liên kết: đọc lại (cột khóa có thể vừa được ghi) và so với snapshot.
  const sheet = await fetchSheet(db, gateway, { projectId: input.projectId, url });
  if (!sheet.ok) return fail(db, link.id, sheet);
  const parsed = parseMasterfile(sheet.data.values, sheet.data.columnMap);
  result.issues = parsed.issues;
  if (parsed.issues.some((issue) => issue.level === "error" && issue.row === null)) {
    return fail(db, link.id, { ok: false, code: "INVALID", message: parsed.issues[0].message });
  }
  const rows = await db.sheetRowLink.findMany({ where: { sheetLinkId: link.id } });
  const taskByKey = new Map(parsed.tasks.filter((task) => task.key).map((task) => [task.key!, task]));
  const groupByKey = new Map(parsed.groups.filter((group) => group.key).map((group) => [group.key!, group]));
  const groupIdByRef = new Map<string, string>();
  for (const row of rows) {
    const group = row.kind === "GROUP" && row.groupId ? groupByKey.get(row.rowKey) : undefined;
    if (group) groupIdByRef.set(group.ref, row.groupId!);
  }
  const users = await db.user.findMany({ where: { isActive: true, deletedAt: null }, select: { id: true, name: true, email: true } });
  const owner = { kind: "PROJECT" as const, id: input.projectId };
  const now = new Date();

  for (const row of rows) {
    const present = row.kind === "TASK" ? taskByKey.has(row.rowKey) : groupByKey.has(row.rowKey);
    if (!present) {
      if (row.taskId || row.groupId) {
        result.missingRows++;
        if (!row.missingSince) await db.sheetRowLink.update({ where: { id: row.id }, data: { missingSince: now } });
      }
      continue;
    }
    if (row.missingSince) await db.sheetRowLink.update({ where: { id: row.id }, data: { missingSince: null } });
    if (row.kind === "GROUP") {
      if (await syncGroup(db, actor, input.projectId, row, groupByKey.get(row.rowKey)!.name)) result.renamedGroups++;
      continue;
    }
    if (!row.taskId) continue;
    const parsedTask = taskByKey.get(row.rowKey)!;
    const task = await db.task.findUnique({ where: { id: row.taskId } });
    if (!task || task.projectId !== input.projectId) continue;

    let assigneeId: string | null | undefined = null;
    if (parsedTask.personName) {
      const user = matchPerson(parsedTask.personName, users);
      assigneeId = user && await isValidActiveAssignee(db, owner, user.id) ? user.id : undefined;
    }
    const groupId = parsedTask.groupRef ? groupIdByRef.get(parsedTask.groupRef) : null;
    const outcome = await syncTask(db, actor, row, task, parsedTask, assigneeId, groupId);
    if (outcome.updated) result.updatedTasks++;
    result.conflicts.push(...outcome.conflicts);
    result.issues.push(...outcome.issues);
  }

  await db.sheetLink.update({
    where: { id: link.id },
    data: { lastModifiedTime: modifiedTime, lastSyncedAt: new Date(), lastSyncError: null },
  });
  if (result.createdTaskIds.length || result.updatedTasks || result.renamedGroups || result.conflicts.length) {
    await db.$transaction((tx) => timelineAudit(tx, actor, input.projectId, "SHEET_SYNCED", null, {
      modifiedTime, created: result.createdTaskIds.length, updated: result.updatedTasks, renamedGroups: result.renamedGroups,
      conflicts: result.conflicts.length, missingRows: result.missingRows,
    }));
  }
  return { ok: true, data: result };
}

async function syncTask(
  db: PrismaClient, actor: { id: string }, row: SheetRowLink, task: Task, parsed: ParsedTask,
  /** null: sheet để trống; undefined: tên chưa khớp thành viên nào. */
  assigneeId: string | null | undefined, groupId: string | null | undefined,
) {
  const conflicts: { row: number; message: string }[] = [];
  const issues: ParseIssue[] = [];
  const app = appSide(task);
  const snap = row.snapshot;
  if (!isTaskSnapshot(snap)) {
    // Dòng nhập trước khi có snapshot: lấy hiện trạng làm mốc, không đổi gì.
    await saveSnapshot(db, row.id, { sheet: sheetSide(parsed, assigneeId ?? null, groupId ?? null), app });
    return { updated: false, conflicts, issues };
  }

  const sheetNow: TaskSide & { personName: string | null } = {
    ...sheetSide(parsed, assigneeId === undefined ? snap.sheet.assigneeId : assigneeId, groupId === undefined ? snap.sheet.groupId : groupId),
  };
  if (assigneeId === undefined) {
    issues.push({ row: parsed.row, level: "warning", message: `Không khớp "${parsed.personName}" với thành viên dự án, giữ người phụ trách cũ.` });
    sheetNow.personName = snap.sheet.personName; // thử lại ở lần sau, khi đã thêm thành viên
  }
  if (task.executionParty !== "COMPANY" && sheetNow.assigneeId === null) sheetNow.assigneeId = snap.sheet.assigneeId;
  if (parsed.executionParty !== task.executionParty) {
    issues.push({ row: parsed.row, level: "warning", message: `"${parsed.title}" đổi bên phụ trách trên sheet; đổi bên thực hiện cần qua đề xuất kế hoạch trong app.` });
  }

  const apply: Partial<Record<(typeof TASK_FIELDS)[number], true>> = {};
  for (const field of TASK_FIELDS) {
    const sheetChanged = field === "assigneeId"
      ? sheetNow.personName !== snap.sheet.personName || sheetNow.assigneeId !== snap.sheet.assigneeId
      : fieldValue(sheetNow, field) !== fieldValue(snap.sheet, field);
    if (!sheetChanged || fieldValue(sheetNow, field) === fieldValue(app, field)) continue;
    const appChanged = fieldValue(app, field) !== fieldValue(snap.app, field);
    if (appChanged) conflicts.push({ row: parsed.row, message: `"${task.title}": ${FIELD_LABELS[field]} đổi ở cả sheet và app, giữ bản app.` });
    else apply[field] = true;
  }

  let current = task;
  let updated = false;
  if (apply.title || apply.description || apply.status || apply.assigneeId || apply.plan) {
    const keepDueInStep = apply.plan && sheetNow.end && task.dueDate && snap.sheet.end &&
      task.dueDate.getTime() === dueAt(snap.sheet.end).getTime();
    const mutated = await mutateTaskWithReview(db, actor, {
      taskId: task.id, expectedUpdatedAt: task.updatedAt.toISOString(),
      ...(apply.status ? { status: sheetNow.status } : {}),
      data: {
        ...(apply.title ? { title: sheetNow.title } : {}),
        ...(apply.description ? { description: sheetNow.description } : {}),
        ...(apply.assigneeId ? { assigneeId: sheetNow.assigneeId } : {}),
        // Hạn cam kết đi theo ngày kết thúc chỉ khi chưa ai chỉnh riêng hạn trong app.
        ...(keepDueInStep ? { dueDate: dueAt(sheetNow.end!) } : {}),
      },
    });
    if (!mutated.ok) issues.push({ row: parsed.row, level: "warning", message: `"${task.title}": ${mutated.error}` });
    else if (!mutated.replay) { current = mutated.current as Task; updated = true; }
  }
  if (apply.plan || apply.groupId) {
    const saved = await previewOrSaveTaskPlan(db, actor, {
      taskId: current.id, expectedPlanningVersion: current.planningVersion, expectedTaskUpdatedAt: current.updatedAt.toISOString(),
      plannedStartOn: apply.plan ? sheetNow.start : app.start, plannedEndOn: apply.plan ? sheetNow.end : app.end,
      ...(apply.groupId ? { groupId: sheetNow.groupId } : {}),
    }, true);
    if (!saved.ok) issues.push({ row: parsed.row, level: "warning", message: `"${task.title}": ${saved.message}` });
    else updated = true;
  }
  const fresh = updated ? await db.task.findUniqueOrThrow({ where: { id: task.id } }) : task;
  await saveSnapshot(db, row.id, { sheet: sheetNow, app: appSide(fresh) });
  return { updated, conflicts, issues };
}

async function syncGroup(db: PrismaClient, actor: { id: string }, projectId: string, row: SheetRowLink, sheetName: string) {
  if (!row.groupId) return false;
  const group = await db.taskTimelineGroup.findUnique({ where: { id: row.groupId } });
  if (!group) return false;
  const snap = isGroupSnapshot(row.snapshot) ? row.snapshot : { sheet: { name: sheetName }, app: { name: group.name } };
  let renamed = false;
  if (sheetName !== snap.sheet.name && group.name === snap.app.name && sheetName !== group.name) {
    const saved = await saveGroupStageA(db, actor, {
      id: group.id, expectedVersion: group.version, projectId, parentId: group.parentId, kind: group.kind, name: sheetName,
    });
    renamed = saved.ok;
  }
  const name = renamed ? sheetName : group.name;
  await db.sheetRowLink.update({ where: { id: row.id }, data: { snapshot: { sheet: { name: sheetName }, app: { name } }, lastSyncedAt: new Date() } });
  return renamed;
}

function saveSnapshot(db: PrismaClient, id: string, snapshot: TaskSnapshot) {
  return db.sheetRowLink.update({ where: { id }, data: { snapshot, lastSyncedAt: new Date() } });
}

async function recordError(db: PrismaClient, linkId: string, message: string) {
  await db.sheetLink.update({ where: { id: linkId }, data: { lastSyncError: message.slice(0, 500), lastSyncedAt: new Date() } }).catch(() => undefined);
}

async function fail<T>(db: PrismaClient, linkId: string, error: Extract<ActionResult<T>, { ok: false }>): Promise<ActionResult<SheetSyncResult>> {
  await recordError(db, linkId, error.message);
  return error;
}

/** Cron: đồng bộ các liên kết, lâu chưa đồng bộ trước. Dừng khi hết thời gian. */
export async function syncAllSheetLinks(db: PrismaClient, gateway: SheetGateway, deadline: number) {
  const links = await db.sheetLink.findMany({ select: { projectId: true }, orderBy: { lastSyncedAt: { sort: "asc", nulls: "first" } }, take: 200 });
  const summary = { checked: 0, changed: 0, failed: 0 };
  for (const { projectId } of links) {
    if (Date.now() > deadline) break;
    summary.checked++;
    try {
      const result = await syncSheetLink(db, gateway, { projectId });
      if (!result.ok) summary.failed++;
      else if (!result.data.skipped) summary.changed++;
    } catch (error) {
      summary.failed++;
      console.error("Sheet sync failed", projectId, error);
    }
  }
  return summary;
}
