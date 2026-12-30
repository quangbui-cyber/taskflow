import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { SheetGateway, SheetTab } from "../lib/googleSheets";
import { applySheetImport, previewSheetImport } from "../lib/sheets/masterfileImport";
import { assertWorkloadDatabaseIdentity, createWorkloadTestDb, withWorkloadUserFixture } from "./helpers/workloadTestDb";

const row = (cells: Record<string, string>) => {
  const out: string[] = [];
  for (const [column, value] of Object.entries(cells)) out[column.charCodeAt(0) - 65] = value;
  return Array.from(out, (value) => value ?? "");
};

function fakeSheet(values: string[][]) {
  const tab: SheetTab = { gid: 1115838130, title: "Tasklist", rowCount: 200, columnCount: 60 };
  const calls = { writes: 0, reads: 0 };
  const gateway: SheetGateway = {
    modifiedTime: async () => "2026-12-20T00:00:00.000Z",
    meta: async (spreadsheetId) => ({ spreadsheetId, title: "[Master File] Test", tabs: [tab, { ...tab, gid: 7, title: "Rehearsal" }] }),
    readValues: async () => { calls.reads++; return values.map((cells) => [...cells]); },
    writeKeys: async (_id, _tab, column, writes) => {
      calls.writes++;
      const index = column.charCodeAt(0) - 65;
      for (const { row: n, value } of writes) {
        while (values.length < n) values.push([]);
        const cells = values[n - 1];
        while (cells.length <= index) cells.push("");
        assert.equal(cells[index], "", "only empty key cells are written");
        cells[index] = value;
      }
    },
  };
  return { gateway, calls, tab };
}

const URL = "https://docs.google.com/spreadsheets/d/1FakeSheetIdForImportTest00000000000000/edit?gid=1115838130#gid=1115838130";

test("Master File import previews, writes row keys, creates the Gantt once and only adds new rows later", async (t) => {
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
        await tx.user.create({ data: { id: memberId, email: `sheet-${memberId}@test.invalid`, name: `Lê Trinhx${tag}`, passwordHash: "unused" } });
        await tx.project.create({ data: {
          id: projectId, name: "Sheet import " + projectId, ownerId: user.id, status: "ON_PROCESS",
          members: { create: [{ userId: user.id }, { userId: memberId }] },
        } });
      });
      const values = [
        row({ B: "Master Plan" }), [],
        row({ B: "Dự Án", E: "Demo", L: "Khách hàng", S: "Client Co" }),
        row({ B: "Ngày tổ chức", E: "14/01/2027 – Venue" }),
        [], [],
        row({ B: "STT", D: "TASK", E: "DETAILS", G: "PIC", H: "STATUS", I: "Start Day", J: "Due Day" }),
        row({ L: "Thứ 2" }), [], [],
        row({ B: "1", D: "Document" }),
        row({ B: "1.1", D: "Proposal" }),
        row({ C: "Proposal", D: "Kế hoạch", E: "Agenda", F: "GA", G: `Trinhx${tag}`, H: "Done", I: "08/12/2026", J: "13/12/2026" }),
        row({ C: "Proposal", D: "Duyệt kế hoạch", F: "OCBS & OCBC", I: "14/12/2026", J: "14/12/2026" }),
        row({ B: "1.2", D: "Hợp đồng", F: "GA", G: "Người lạ", I: "25/12/2026", J: "28/12/2026" }),
      ];
      const { gateway, calls } = fakeSheet(values);

      const preview = await previewSheetImport(db, gateway, user, { projectId, url: URL });
      assert.ok(preview.ok, JSON.stringify(preview));
      const p = preview.data;
      assert.equal(p.tabTitle, "Tasklist");
      assert.equal(p.eventDate, "2027-01-14");
      assert.deepEqual(p.counts, { newTasks: 3, linkedTasks: 0, newGroups: 3, unassigned: 1, clientTasks: 1 });
      assert.equal(p.tasks[0].assigneeName, `Lê Trinhx${tag}`);
      assert.equal(p.tasks[1].assigneeName, "Workload fixture", "client task is followed by the importer");
      assert.ok(p.issues.some((issue) => issue.row === 15 && issue.message.includes("Người lạ")));
      assert.equal(calls.writes, 0, "preview never writes to the sheet");

      const staleTry = await applySheetImport(db, gateway, user, { projectId, url: URL, fingerprint: "0".repeat(64), requestId: "req-stale-000001" });
      assert.equal(staleTry.ok ? "" : staleTry.code, "STALE");
      assert.equal(calls.writes, 0);

      const requestId = "req-" + randomUUID();
      const applied = await applySheetImport(db, gateway, user, { projectId, url: URL, fingerprint: p.fingerprint, requestId });
      assert.ok(applied.ok, JSON.stringify(applied));
      assert.equal(applied.data.createdTaskIds.length, 3);
      assert.equal(applied.data.createdGroups, 3);
      assert.ok(values.slice(10, 15).every((cells) => /^MS-[A-Z0-9]{8}$/.test(cells[0])), "every group/task row got a key in column A");

      const tasks = await db.task.findMany({ where: { projectId }, orderBy: { order: "asc" }, include: { timelineGroup: true, sheetRowLink: true } });
      assert.deepEqual(tasks.map((task) => [task.title, task.timelineGroup?.name, task.status, task.executionParty]), [
        ["Kế hoạch", "Proposal", "DONE", "COMPANY"],
        ["Duyệt kế hoạch", "Proposal", "TODO", "CLIENT"],
        ["Hợp đồng", "Hợp đồng", "TODO", "COMPANY"],
      ]);
      assert.equal(tasks[0].assigneeId, memberId);
      assert.equal(tasks[0].plannedStartOn?.toISOString().slice(0, 10), "2026-12-08");
      assert.equal(tasks[0].dueDate?.toISOString(), "2026-12-13T10:00:00.000Z");
      assert.ok(tasks[0].completedAt);
      assert.equal(tasks[1].externalPartyName, "OCBS & OCBC");
      assert.equal(tasks[1].assigneeId, user.id);
      assert.equal(tasks[2].assigneeId, null);
      assert.ok(tasks.every((task) => task.sheetRowLink));
      const groups = await db.taskTimelineGroup.findMany({ where: { projectId }, orderBy: { sortOrder: "asc" } });
      assert.deepEqual(groups.map((group) => [group.name, group.kind, group.parentId === null]), [
        ["Document", "PHASE", true], ["Proposal", "SCOPE", false], ["Hợp đồng", "SCOPE", false],
      ]);
      const milestones = await db.projectMilestone.findMany({ where: { projectId } });
      assert.deepEqual(milestones.map((m) => [m.onDate.toISOString().slice(0, 10), m.isEventDay, m.isFixed]), [["2027-01-14", true, true]]);

      const replay = await applySheetImport(db, gateway, user, { projectId, url: URL, fingerprint: p.fingerprint, requestId });
      assert.ok(replay.ok);
      assert.deepEqual(replay.data.createdTaskIds, applied.data.createdTaskIds);

      values.push(row({ D: "Ký hợp đồng", F: "OCBS & OCBC", I: "31/12/2026", J: "04/01/2027" }));
      const again = await previewSheetImport(db, gateway, user, { projectId, url: URL });
      assert.ok(again.ok);
      assert.deepEqual(again.data.counts, { newTasks: 1, linkedTasks: 3, newGroups: 0, unassigned: 0, clientTasks: 1 });
      assert.ok(again.data.linkedToProject && again.data.eventMilestoneExists);
      const second = await applySheetImport(db, gateway, user, { projectId, url: URL, fingerprint: again.data.fingerprint, requestId: "req-" + randomUUID() });
      assert.ok(second.ok, JSON.stringify(second));
      const added = await db.task.findUniqueOrThrow({ where: { id: second.data.createdTaskIds[0] }, include: { timelineGroup: true } });
      assert.equal(added.timelineGroup?.name, "Hợp đồng");
      assert.equal(await db.task.count({ where: { projectId } }), 4);
      assert.equal(await db.projectMilestone.count({ where: { projectId } }), 1);

      const other = await previewSheetImport(db, gateway, user, { projectId, url: URL.replace("1FakeSheet", "2FakeSheet") });
      assert.equal(other.ok ? "" : other.code, "INVALID", "a project links to one Master File only");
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
