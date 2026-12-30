import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyParty, matchPerson, newRowKey, normalizeColumnMap, parseMasterfile, parseSheetDate, parseSheetStatus,
} from "../lib/sheets/masterfile";

// Bố cục giống tab Tasklist: A trống, B STT, C nhãn, D task, E chi tiết, F bên, G người, H trạng thái, I/J ngày.
const row = (cells: Record<string, string>) => {
  const out: string[] = [];
  for (const [column, value] of Object.entries(cells)) out[column.charCodeAt(0) - 65] = value;
  return Array.from(out, (value) => value ?? "");
};

const sheet = [
  row({ B: "Master Plan" }),
  [],
  row({ B: "Dự Án", E: "Demo x Client", L: "Khách hàng", S: "Client Co" }),
  row({ B: "Ngày tổ chức", E: "14/01/2027 – Venue, Lầu 30", L: "Ngày bắt đầu", S: "14/12/2026" }),
  row({ B: "Số ngày còn lại", E: "25" }),
  [],
  row({ B: "STT", D: "TASK", E: "DETAILS", G: "PIC", H: "STATUS", I: "Start Day", J: "Due Day", K: "Days", L: "14/12/2026" }),
  row({ L: "Thứ 2", M: "Thứ 3" }),
  row({ L: "14", M: "15" }),
  [],
  row({ B: "1", D: "Document" }),
  row({ B: "1.1", D: "Proposal" }),
  row({ C: "Proposal", D: "Kế hoạch triển khai", E: "Mục tiêu,\r\nagenda", F: "GA", G: "Trinh", H: "Done", I: "08/12/2026", J: "13/12/2026", K: "6" }),
  row({ C: "Proposal", D: "Duyệt kế hoạch", F: "OCBS & OCBC", H: "Done", I: "14/12/2026", J: "14/12/2026" }),
  row({ B: "2", D: "Video" }),
  row({ B: "2.1", C: "Clip", D: "Video clip Vision", E: "Part 02", F: "OCBS", I: "03/01/2027", J: "07/01/2027" }),
  row({ B: "2.2", D: "Video loyalty", E: "Part 02", F: "OCBS" }),
  row({ D: "Demo clip", F: "GA", G: "Izzie", H: "Doing", I: "16/12/2026", J: "18/12/2026" }),
  row({ D: "Feedback", F: "Client & GA", I: "20/12/2026", J: "18/12/2026" }),
  row({ D: "Final", F: "GA", G: "Izzie", H: "Chờ duyệt", I: "31/02/2027", J: "05/01/2027" }),
];

test("parses header meta, two group levels and tasks in sheet order", () => {
  const parsed = parseMasterfile(sheet);
  assert.equal(parsed.headerRow, 7);
  assert.equal(parsed.projectName, "Demo x Client");
  assert.equal(parsed.clientName, "Client Co");
  assert.equal(parsed.eventDate, "2027-01-14");
  assert.deepEqual(parsed.groups.map((g) => [g.code, g.name, g.parentRef]), [
    ["1", "Document", null], ["1.1", "Proposal", "g11"], ["2", "Video", null], ["2.1", "Video clip Vision", "g15"], ["2.2", "Video loyalty", "g15"],
  ]);
  assert.deepEqual(parsed.tasks.map((t) => [t.row, t.title, t.groupRef]), [
    [13, "Kế hoạch triển khai", "g12"], [14, "Duyệt kế hoạch", "g12"], [16, "Video clip Vision", "g16"],
    [18, "Demo clip", "g17"], [19, "Feedback", "g17"], [20, "Final", "g17"],
  ]);
  const first = parsed.tasks[0];
  assert.equal(first.description, "Mục tiêu,\nagenda");
  assert.deepEqual([first.executionParty, first.personName, first.status, first.start, first.end], ["COMPANY", "Trinh", "DONE", "2026-12-08", "2026-12-13"]);
  assert.deepEqual([parsed.tasks[1].executionParty, parsed.tasks[1].externalPartyName], ["CLIENT", "OCBS & OCBC"]);
  assert.equal(parsed.tasks[2].fromGroupRow, true);
  assert.equal(parsed.tasks[3].status, "IN_PROGRESS");
});

test("bad dates and unknown status import without schedule and with a warning", () => {
  const parsed = parseMasterfile(sheet);
  const feedback = parsed.tasks.find((t) => t.title === "Feedback")!;
  const final = parsed.tasks.find((t) => t.title === "Final")!;
  assert.equal(feedback.executionParty, "COMPANY");
  assert.deepEqual([feedback.start, feedback.end], [null, null]);
  assert.deepEqual([final.start, final.end, final.status], [null, null, "TODO"]);
  assert.deepEqual(parsed.issues.map((i) => [i.row, i.level]), [[19, "warning"], [20, "warning"], [20, "warning"]]);
  assert.ok(!parsed.issues.some((i) => i.level === "error"));
});

test("row keys in column A are read, foreign text and copied keys block the row", () => {
  const keyed = sheet.map((cells) => [...cells]);
  keyed[12][0] = "MS-ABCDEFGH";
  keyed[13][0] = "ghi chú";
  keyed[17][0] = "MS-ABCDEFGH";
  const parsed = parseMasterfile(keyed);
  assert.equal(parsed.tasks.find((t) => t.row === 13)?.key, "MS-ABCDEFGH");
  assert.ok(!parsed.tasks.some((t) => t.row === 14 || t.row === 18));
  assert.deepEqual(parsed.issues.filter((i) => i.level === "error").map((i) => i.row), [14, 18]);
});

test("missing header is a single error", () => {
  const parsed = parseMasterfile([row({ B: "No", D: "Việc" })]);
  assert.equal(parsed.tasks.length, 0);
  assert.equal(parsed.issues[0].level, "error");
});

test("custom column map moves fields and rejects duplicates", () => {
  assert.equal(normalizeColumnMap({ person: "F", party: "F" }), null);
  assert.equal(normalizeColumnMap({ person: "1" }), null);
  const map = normalizeColumnMap({ party: "G", person: "F" })!;
  const swapped = sheet.map((cells) => { const copy = [...cells]; [copy[5], copy[6]] = [copy[6] ?? "", copy[5] ?? ""]; return copy; });
  const parsed = parseMasterfile(swapped, map);
  assert.deepEqual([parsed.tasks[0].personName, parsed.tasks[0].executionParty], ["Trinh", "COMPANY"]);
});

test("helpers: dates, status, party and people", () => {
  assert.equal(parseSheetDate("1/2/2027"), "2027-02-01");
  assert.equal(parseSheetDate("2027-02-01"), "2027-02-01");
  assert.equal(parseSheetDate("29/02/2027"), null);
  assert.equal(parseSheetStatus(" ĐANG LÀM "), "IN_PROGRESS");
  assert.equal(parseSheetStatus("Hoàn thành"), "DONE");
  assert.equal(classifyParty("Client & GA").executionParty, "COMPANY");
  assert.equal(classifyParty("GAP Co").executionParty, "CLIENT");
  const users = [
    { id: "1", name: "Nguyễn Thị Trinh", email: "trinh@x.vn" },
    { id: "2", name: "Lê Bảo Anh", email: "anh.le@x.vn" },
    { id: "3", name: "Trần Anh", email: "tran.anh@x.vn" },
  ];
  assert.equal(matchPerson("Trinh", users)?.id, "1");
  assert.equal(matchPerson("Bảo Anh", users)?.id, "2");
  assert.equal(matchPerson("Anh", users), null);
  assert.equal(matchPerson("tran.anh", users)?.id, "3");
  assert.match(newRowKey((n) => new Uint8Array(n).fill(7)), /^MS-[A-Z0-9]{8}$/);
});
