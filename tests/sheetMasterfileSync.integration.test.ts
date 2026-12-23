import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { SheetGateway, SheetTab } from "../lib/googleSheets";
import { applySheetImport, previewSheetImport } from "../lib/sheets/masterfileImport";
import { syncSheetLink } from "../lib/sheets/masterfileSync";
import { assertWorkloadDatabaseIdentity, createWorkloadTestDb, withWorkloadUserFixture } from "./helpers/workloadTestDb";

const row = (cells: Record<string, string>) => {
  const out: string[] = [];
  for (const [column, value] of Object.entries(cells)) out[column.charCodeAt(0) - 65] = value;
  return Array.from(out, (value) => value ?? "");
};
const URL = "https://docs.google.com/spreadsheets/d/1FakeSheetIdForSyncTest0000000000000000/edit#gid=5";

test("Sheet sync applies sheet-only edits, keeps app edits on conflict, flags removed rows and skips unchanged files", async (t) => {
  for (const [key, value] of Object.entries({ WORKLOAD_ENABLED: "true", WORKLOAD_PLANNING_ENABLED: "false" })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const db = await createWorkloadTestDb();
  const projectId = randomUUID();
  const memberId = randomUUID();
  const tag = memberId.slice(0, 6);
  try {
    await withWorkloadUserFixture(db, async (user) => { try {
      await db.$transaction(async (tx) => {
        await assertWorkloadDatabaseIdentity(tx);
        await tx.user.create({ data: { id: memberId, email: `sync-${memberId}@test.invalid`, name: `Lê Synch${tag}`, passwordHash: "unused" } });
        await tx.project.create({ data: {
          id: projectId, name: "Sheet sync " + projectId, ownerId: user.id, status: "ON_PROCESS",
          members: { create: [{ userId: user.id }, { userId: memberId }] },
        } });
      });
      const values = [
        row({ B: "STT", D: "TASK", G: "PIC", H: "STATUS", I: "Start", J: "Due" }),
        row({ B: "1", D: "Design" }),
        row({ D: "KV", F: "GA", I: "15/12/2026", J: "16/12/2026" }),
        row({ D: "Thư mời", F: "GA", G: `Synch${tag}`, I: "18/12/2026", J: "21/12/2026" }),
        row({ D: "Duyệt KV", F: "OCBS", I: "16/12/2026", J: "17/12/2026" }),
        row({ D: "In ấn", F: "GA", I: "24/12/2026", J: "30/12/2026" }),
      ];
      const tab: SheetTab = { gid: 5, title: "Tasklist", rowCount: 50, columnCount: 20 };
      let version = 1;
      const gateway: SheetGateway = {
        modifiedTime: async () => `2026-12-20T00:00:0${version}.000Z`,
        meta: async (spreadsheetId) => ({ spreadsheetId, title: "Sync test", tabs: [tab] }),
        readValues: async () => values.map((cells) => [...cells]),
        writeKeys: async (_id, _tab, _column, writes) => {
          for (const { row: n, value } of writes) values[n - 1][0] = value;
        },
      };
      const preview = await previewSheetImport(db, gateway, user, { projectId, url: URL });
      assert.ok(preview.ok, JSON.stringify(preview));
      const imported = await applySheetImport(db, gateway, user, { projectId, url: URL, fingerprint: preview.data.fingerprint, requestId: "req-" + randomUUID() });
      assert.ok(imported.ok, JSON.stringify(imported));
      const byTitle = async (title: string) => db.task.findFirstOrThrow({ where: { projectId, title } });
      const kv = await byTitle("KV");

      // Lần đầu sau khi nhập: modifiedTime chưa lưu nên chạy, nhưng không có gì đổi.
      const first = await syncSheetLink(db, gateway, { projectId });
      assert.ok(first.ok && !first.data.skipped && first.data.updatedTasks === 0, JSON.stringify(first));
      const same = await syncSheetLink(db, gateway, { projectId });
      assert.ok(same.ok && same.data.skipped, "unchanged file is skipped");

      // App sửa tên "Thư mời"; sheet cũng sửa tên dòng đó (xung đột) và sửa các dòng khác.
      const invite = await byTitle("Thư mời");
      await db.task.update({ where: { id: invite.id }, data: { title: "Thư mời (app)" } });
      values[1][3] = "Design & Production";
      values[2][7] = "Done";
      values[2][8] = "15/12/2026"; values[2][9] = "17/12/2026";
      values[3][3] = "Thư mời (sheet)";
      values[3][6] = "";
      values.splice(5, 1); // xóa dòng "In ấn"
      values.push(row({ D: "Gửi thư mời", F: "OCBS", I: "30/12/2026", J: "05/01/2027" }));
      version = 2;

      const synced = await syncSheetLink(db, gateway, { projectId });
      assert.ok(synced.ok, JSON.stringify(synced));
      assert.equal(synced.data.createdTaskIds.length, 1, "new row imported");
      assert.equal(synced.data.renamedGroups, 1);
      assert.equal(synced.data.missingRows, 1);
      assert.deepEqual(synced.data.conflicts.map((c) => c.message.includes("tên việc")), [true]);

      const kvAfter = await db.task.findUniqueOrThrow({ where: { id: kv.id } });
      assert.equal(kvAfter.status, "DONE");
      assert.ok(kvAfter.completedAt);
      assert.equal(kvAfter.plannedEndOn?.toISOString().slice(0, 10), "2026-12-17");
      assert.equal(kvAfter.dueDate?.toISOString(), "2026-12-17T10:00:00.000Z", "due date follows the sheet end while untouched in app");
      const inviteAfter = await db.task.findUniqueOrThrow({ where: { id: invite.id } });
      assert.equal(inviteAfter.title, "Thư mời (app)", "app wins on conflict (GS-01)");
      assert.equal(inviteAfter.assigneeId, null, "person cleared in sheet");
      const client = await byTitle("Duyệt KV");
      assert.equal(client.assigneeId, user.id, "client task keeps its internal follower");
      assert.equal((await byTitle("In ấn")).status, "TODO", "removed row keeps its task (GS-02)");
      const missing = await db.sheetRowLink.findMany({ where: { sheetLink: { projectId }, missingSince: { not: null } } });
      assert.equal(missing.length, 1);
      const group = await db.taskTimelineGroup.findFirstOrThrow({ where: { projectId, parentId: null } });
      assert.equal(group.name, "Design & Production");

      // Sheet không đổi tiếp: các trường xung đột không bị áp lại.
      version = 3;
      const again = await syncSheetLink(db, gateway, { projectId });
      assert.ok(again.ok && again.data.updatedTasks === 0 && again.data.conflicts.length === 0, JSON.stringify(again));
      assert.equal((await db.task.findUniqueOrThrow({ where: { id: invite.id } })).title, "Thư mời (app)");
    } finally {
      await db.$transaction(async (tx) => {
        await assertWorkloadDatabaseIdentity(tx);
        await tx.timelineAudit.deleteMany({ where: { projectId } });
        await tx.taskPlanRevision.deleteMany({ where: { task: { projectId } } });
        await tx.project.deleteMany({ where: { id: projectId } });
        await tx.user.deleteMany({ where: { id: memberId } });
      });
    } });
  } finally {
    await db.$disconnect();
  }
});
