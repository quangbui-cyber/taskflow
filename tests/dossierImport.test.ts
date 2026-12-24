import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import { summarizeDossier } from "../lib/dossiers";
import {
  DossierImportError,
  matchClient,
  matchOwner,
  parseDossierWorkbook,
  parseEventDates,
  samePurchaseOrder,
} from "../lib/dossierImport";

const TODAY = "2026-12-22";
const link = (url: string, text: string) => ({ formula: `HYPERLINK("${url}","${text}")`, result: text }) as ExcelJS.CellFormulaValue;

/** File mẫu cùng cấu trúc với bảng theo dõi thật, số liệu bịa. */
function sampleWorkbook() {
  const workbook = new ExcelJS.Workbook();
  const contract = workbook.addWorksheet("Alpha");
  contract.addRow(["STT", "Tên Chương trình ", "Thời gian thực hiện ", "Người phụ trách", "HD & Nghiệm thu", "Thanh toán", "Hoá đơn", "Số tiền (trước VAT)", "VAT", "Sau VAT", "Link", "Hóa đơn", "Hóa đơn nháp", "UNC", "Note"]);
  contract.addRow([1, "Booth khai mạc", { formula: "DATE(2026,7,31)", result: "2026-07-31T00:00:00.000Z" }, "Hoa", "Đã gửi", "Chưa thanh toán", "Đã xuất hoá đơn", 100_000_000, 8_000_000, { formula: "SUM(H2:I2)", result: 108_000_000 }, link("https://drive.google.com/a", "Hồ sơ"), { text: "88\n89", hyperlink: "https://drive.google.com/b" }, null, null, "HĐ ký 27/07/2026, BBNT 03/08/2026, DNTT 05/08/2026. Hoá đơn đã xuất 100.000.000, cần xuất bổ sung 8.000.000"]);
  contract.addRow([2, "Teambuilding", "13-15/11", "", "Đã gửi", "Đã thanh toán", "Đã xuất hoá đơn", 100, 8, 108, null, 164, null, "13/11/2026 08:20:57 - 60\n27/11/2026 15:25:08 - 48", null]);
  contract.addRow([3, "Lưu động", "11/11, 19-20/12, 23-24/12", "Hoa ", "Đã gửi file mềm", "Chưa thanh toán", "Chưa xuất hoá đơn", 200, 16, 216, null, null, null, null, "HĐ ký 03/11/2026"]);
  contract.addRow([4, null, null, null, null, null, null, null, { formula: "8%*H5" }, { formula: "SUM(H5:I5)" }]);

  const po = workbook.addWorksheet("Beta");
  po.addRow(["#", "Dự án / Hạng mục", "Ngày thực hiện", "Phụ trách", "Tiến độ", "Mã PO ↗", "HĐ / Nghiệm thu", "Hóa đơn", "Thanh toán", "Trước VAT", "VAT", "Tổng hóa đơn", "Link hóa đơn", "Hồ sơ dự án", "Tệp PO", "Ghi chú", "Số hóa đơn", "Giá trị PO", "Ngày đặt PO", "Đã trả theo Citi", "Ngày Citi", "Tệp hóa đơn", "Nguồn thanh toán"]);
  const row = (name: string, code: string, status: string, paid: string, money: (number | null)[], note: string, extra: unknown[]) =>
    po.addRow([1, name, null, "Dự", status, code, "? Chưa rõ", "✓ Đã xuất", paid, ...money, null, null, link("https://drive.google.com/po", "PDF PO"), note, ...extra]);
  row("Khai trương – sân khấu", "C-10000000001", "✓ Đã xong", "? Chờ xác nhận", [27.4, 2.2, 29.6], "Coupa 21/12: đã nộp PDF + XML, Pending Approval.", ["1C26TCS1", 30, "2026-12-01"]);
  row("Khai trương – áo dài", "C-10000000002", "✓ Đã xong", "? Chờ xác nhận", [null, null, null], "HĐ 2 đã xuất, chưa nộp Coupa: chờ địa chỉ.", ["", 7_800_000, "2026-12-05"]);
  row("Kệ hoa", "C-10000000003", "? Chưa rõ", "? Chờ xác nhận", [null, null, 1_080_000], "Coupa Approved to Pay ngày 26/10/2026.", ["1C26TCS3", 1_080_000, "2026-10-20"]);
  row("Cúp", "C-10000000004", "✓ Đã xong", "✓ Đã trả (Citi)", [4_400_000, 352_000, 4_752_000], "", ["1C26TCS4", 4_400_000, "2026-07-02", 4_752_000, "2026-09-03"]);
  row("Đơn huỷ", "C-10000000005", "× Đã hủy", "× PO đã hủy", [null, null, null], "", ["", 900, "2026-07-02"]);
  workbook.addWorksheet("Ghi chú khác").addRow(["không phải bảng hồ sơ"]);
  return workbook;
}

const parsed = () => parseDossierWorkbook(sampleWorkbook(), TODAY);
const find = (name: string) => parsed().flatMap((sheet) => sheet.dossiers).find((dossier) => dossier.name === name)!;
const summary = (name: string) => summarizeDossier(find(name), TODAY);

test("each customer tab becomes one sheet and empty rows are skipped", () => {
  assert.deepEqual(parsed().map((sheet) => [sheet.name, sheet.process, sheet.dossiers.length]), [["Alpha", "CONTRACT", 3], ["Beta", "PO", 5]]);
  assert.throws(() => parseDossierWorkbook(new ExcelJS.Workbook(), TODAY), DossierImportError);
});

test("contract rows keep dates, short invoices and links", () => {
  const booth = find("Booth khai mạc");
  assert.deepEqual(booth.milestones, [
    { step: "CONTRACT", doneOn: "2026-07-27" },
    { step: "ACCEPTANCE", doneOn: "2026-08-03" },
    { step: "REQUEST", doneOn: "2026-08-05" },
    { step: "SENT", doneOn: null },
  ]);
  assert.deepEqual([booth.netAmount, booth.vatAmount, booth.amount], [100_000_000, 8_000_000, 108_000_000]);
  assert.deepEqual(booth.invoices, [{ number: "88, 89", issuedOn: null, amount: 100_000_000 }]);
  assert.equal(booth.driveFolderUrl, "https://drive.google.com/a");
  assert.equal(summary("Booth khai mạc").next, "Xuất bổ sung hoá đơn 8.000.000");
});

test("payment lines become separate receipts", () => {
  assert.deepEqual(find("Teambuilding").receipts, [
    { receivedOn: "2026-11-13", amount: 60 },
    { receivedOn: "2026-11-27", amount: 48 },
  ]);
  assert.equal(summary("Teambuilding").group, "paid");
});

test("a soft copy is not a sent dossier", () => {
  const roadshow = find("Lưu động");
  assert.deepEqual(roadshow.milestones, [{ step: "CONTRACT", doneOn: "2026-11-03" }]);
  assert.deepEqual([roadshow.eventStart, roadshow.eventEnd], ["2026-11-11", "2026-12-24"]);
  assert.match(roadshow.note ?? "", /Đã gửi file mềm/);
  assert.equal(summary("Lưu động").group, "run");
});

test("PO rows read Coupa and Citi progress from the notes", () => {
  assert.deepEqual(find("Khai trương – sân khấu").milestones, [
    { step: "PO", doneOn: "2026-12-01" },
    { step: "COUPA", doneOn: "2026-12-21" },
  ]);
  assert.equal(summary("Khai trương – áo dài").next, "Nộp Coupa");
  assert.equal(find("Khai trương – áo dài").amount, 7_800_000);
  assert.equal(summary("Kệ hoa").next, "Chờ Citi chuyển tiền");
  assert.equal(find("Cúp").amount, 4_752_000);
  assert.equal(summary("Cúp").next, "Thu đủ 03/09/2026");
  assert.equal(summary("Đơn huỷ").group, "cancelled");
});

test("items of one event are grouped by the name before the dash", () => {
  assert.equal(find("Khai trương – sân khấu").eventName, "Khai trương");
  assert.equal(find("Khai trương – áo dài").eventName, "Khai trương");
  assert.equal(find("Kệ hoa").eventName, null);
});

test("event dates without a year pick the nearest one", () => {
  assert.deepEqual(parseEventDates("8-10/12", TODAY), { start: "2026-12-08", end: "2026-12-10" });
  assert.deepEqual(parseEventDates("05/01", TODAY), { start: "2027-01-05", end: "2027-01-05" });
  assert.deepEqual(parseEventDates("22–24/09/2026", TODAY), { start: "2026-09-22", end: "2026-09-24" });
  assert.deepEqual(parseEventDates("", TODAY), { start: null, end: null });
});

test("people, customers and PO numbers are matched only when unambiguous", () => {
  const people = [{ id: "1", name: "Trần Văn Dự" }, { id: "2", name: "Lê Hoàng Long" }, { id: "3", name: "Phạm Long" }];
  assert.equal(matchOwner("Dự", people)?.id, "1");
  assert.equal(matchOwner("Long", people), null);
  // "Du" không dấu là tên khác.
  assert.equal(matchOwner("Du", people), null);
  const clients = [{ id: "a", name: "Alpha Việt Nam" }, { id: "b", name: "Beta 1" }, { id: "c", name: "Beta 2" }];
  assert.equal(matchClient("Alpha", clients)?.id, "a");
  assert.equal(matchClient("Beta", clients), null);
  assert.equal(samePurchaseOrder("C-10001234567", "1234567"), true);
  assert.equal(samePurchaseOrder("C-10001234567", "1234568"), false);
  assert.equal(samePurchaseOrder("C-10001234567", "33"), false);
});
