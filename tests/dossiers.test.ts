import assert from "node:assert/strict";
import test from "node:test";
import {
  canManageDossiers,
  canViewDossiers,
  parseDateKey,
  parseMoney,
  readDossierInput,
  summarizeDossier,
  todayKey,
  type DossierFacts,
} from "../lib/dossiers";
import { parseUploadRequest } from "../lib/driveUpload";
import { validateUploadMeta } from "../lib/projectFiles";
import { HUBS, visibleSections } from "../lib/navigation";

const TODAY = "2026-12-22";
const facts = (values: Partial<DossierFacts>): DossierFacts => ({
  process: "CONTRACT",
  amount: 108_000_000,
  eventEnd: "2026-10-01",
  blocker: null,
  cancelled: false,
  milestones: [],
  invoices: [],
  receipts: [],
  ...values,
});
const done = (...steps: string[]) => steps.map((step) => ({ step, doneOn: "2026-10-02" }));

test("a contract dossier walks from contract to payment", () => {
  const next = (values: Partial<DossierFacts>) => {
    const summary = summarizeDossier(facts(values), TODAY);
    return [summary.group, summary.next];
  };
  const papers = done("CONTRACT", "ACCEPTANCE", "REQUEST");
  const invoices = [{ amount: 108_000_000, issuedOn: "2026-10-05" }];
  assert.deepEqual(next({}), ["todo", "Bổ sung hợp đồng"]);
  assert.deepEqual(next({ milestones: done("CONTRACT") }), ["todo", "Ký nghiệm thu"]);
  assert.deepEqual(next({ milestones: papers }), ["todo", "Xuất hoá đơn"]);
  assert.deepEqual(next({ milestones: papers, amount: null }), ["todo", "Nhập số tiền, xuất hoá đơn"]);
  assert.deepEqual(next({ milestones: papers, invoices }), ["todo", "Gửi hồ sơ cho khách"]);
  assert.deepEqual(next({ milestones: [...papers, ...done("SENT")], invoices }), ["wait", "Chờ khách thanh toán"]);
  assert.deepEqual(
    next({ milestones: [...papers, ...done("SENT")], invoices, receipts: [{ amount: 100_000_000, receivedOn: "2026-11-01" }] }),
    ["wait", "Chờ thu nốt 8.000.000"]
  );
});

test("a signed project that has not finished running is not work yet", () => {
  const running = summarizeDossier(facts({ milestones: done("CONTRACT"), eventEnd: "2026-12-24" }), TODAY);
  assert.deepEqual([running.group, running.next, running.waitingDays], ["run", "Nghiệm thu sau 24/12", null]);
  const lastDay = summarizeDossier(facts({ milestones: done("CONTRACT"), eventEnd: TODAY }), TODAY);
  assert.equal(lastDay.group, "run");
  const po = summarizeDossier(facts({ process: "PO", milestones: done("PO"), eventEnd: "2026-12-31" }), TODAY);
  assert.deepEqual([po.group, po.next], ["run", "Xuất hoá đơn sau 31/12"]);
});

test("a sent dossier with a short invoice goes back to the to-do list", () => {
  const summary = summarizeDossier(
    facts({
      amount: 136_080_000,
      milestones: done("CONTRACT", "ACCEPTANCE", "REQUEST", "SENT"),
      invoices: [{ amount: 131_760_000, issuedOn: null }],
    }),
    TODAY
  );
  assert.equal(summary.group, "todo");
  assert.equal(summary.next, "Xuất bổ sung hoá đơn 4.320.000");
  assert.equal(summary.steps.find((step) => step.key === "INVOICE")?.state, "partial");
  assert.equal(summary.receivable, 131_760_000);
  assert.equal(summary.uninvoiced, 4_320_000);
});

test("a PO dossier follows Coupa and Citi", () => {
  const invoices = [{ amount: 108_000_000, issuedOn: null }];
  const next = (milestones: DossierFacts["milestones"]) => {
    const summary = summarizeDossier(facts({ process: "PO", milestones, invoices }), TODAY);
    return [summary.group, summary.next];
  };
  assert.deepEqual(next(done("PO")), ["todo", "Nộp Coupa"]);
  assert.deepEqual(next(done("PO", "COUPA")), ["wait", "Chờ Coupa duyệt"]);
  assert.deepEqual(next(done("PO", "COUPA", "APPROVAL")), ["wait", "Chờ Citi chuyển tiền"]);
});

test("payments decide when a dossier is paid", () => {
  const receipts = [
    { amount: 60_000_000, receivedOn: "2026-11-13" },
    { amount: 48_000_000, receivedOn: "2026-11-27" },
  ];
  const paid = summarizeDossier(facts({ receipts, invoices: [{ amount: 108_000_000, issuedOn: null }] }), TODAY);
  assert.deepEqual([paid.group, paid.next, paid.receivable, paid.uninvoiced], ["paid", "Thu đủ 27/11/2026", 0, 0]);
  // Chưa chốt số tiền thì đủ hay thiếu tính theo hoá đơn.
  const byInvoice = summarizeDossier(facts({ amount: null, receipts, invoices: [{ amount: 120_000_000, issuedOn: null }] }), TODAY);
  assert.deepEqual([byInvoice.group === "paid", byInvoice.receivable], [false, 12_000_000]);
  // Chưa có gì thì không thể coi là đã thu.
  assert.notEqual(summarizeDossier(facts({ amount: null }), TODAY).group, "paid");
});

test("blockers and cancellation win over the normal next step", () => {
  const blocked = summarizeDossier(
    facts({ blocker: "Sửa địa chỉ trên hoá đơn", process: "PO", milestones: done("PO", "COUPA"), invoices: [{ amount: 108_000_000, issuedOn: null }] }),
    TODAY
  );
  assert.deepEqual([blocked.group, blocked.next], ["todo", "Sửa địa chỉ trên hoá đơn"]);
  const cancelled = summarizeDossier(facts({ cancelled: true, invoices: [{ amount: 50_000_000, issuedOn: null }] }), TODAY);
  assert.deepEqual([cancelled.group, cancelled.receivable, cancelled.uninvoiced], ["cancelled", 0, 0]);
});

test("waiting days count from the latest dated milestone of the current process", () => {
  const milestones = [
    { step: "PO", doneOn: "2026-12-01" },
    { step: "COUPA", doneOn: null },
    { step: "SENT", doneOn: "2026-12-21" },
  ];
  assert.equal(summarizeDossier(facts({ process: "PO", milestones }), TODAY).waitingDays, 21);
  assert.equal(summarizeDossier(facts({}), TODAY).waitingDays, null);
});

test("today follows Vietnam time", () => {
  assert.equal(todayKey(new Date("2026-12-22T17:30:00Z")), "2026-12-23");
});

test("only finance roles see dossiers; import and delete are narrower", () => {
  assert.deepEqual(["ADMIN", "ACCOUNT", "ACCOUNTANT", "USER"].map(canViewDossiers), [true, true, true, false]);
  assert.deepEqual(["ADMIN", "ACCOUNT", "ACCOUNTANT", "USER"].map(canManageDossiers), [true, false, true, false]);
  const hub = HUBS.find((item) => item.key === "projects")!;
  const flags = { showMeetings: true, showRevenue: false, showSuppliers: false, showHr: false };
  assert.equal(visibleSections(hub, { ...flags, showDossiers: true }).some((section) => section.key === "dossiers"), true);
  assert.equal(visibleSections(hub, flags).some((section) => section.key === "dossiers"), false);
});

test("money and dates typed by hand", () => {
  assert.equal(parseMoney("12.500.000 ₫"), 12_500_000);
  assert.equal(parseMoney(""), null);
  assert.equal(Number.isNaN(parseMoney("12.5")), true);
  assert.equal(Number.isNaN(parseMoney("-5")), true);
  assert.equal(parseDateKey("2026-02-30"), undefined);
  assert.equal(parseDateKey("2026-02-28"), "2026-02-28");
});

test("the dossier form checks amounts, dates and links", () => {
  const form = (values: Record<string, string>) => {
    const data = new FormData();
    for (const [key, value] of Object.entries({ name: "Booth", process: "CONTRACT", clientId: "c1", ...values })) data.set(key, value);
    return readDossierInput(data);
  };
  const ok = form({ netAmount: "100.000.000", vatAmount: "8.000.000", amount: "108.000.000", eventStart: "2026-10-01" });
  assert.equal("error" in ok ? null : ok.amount, 108_000_000);
  assert.equal("error" in ok ? null : ok.eventEnd, "2026-10-01");
  assert.match((form({ netAmount: "100", vatAmount: "8", amount: "200" }) as { error: string }).error, /chưa khớp/);
  assert.match((form({ eventStart: "2026-10-02", eventEnd: "2026-10-01" }) as { error: string }).error, /sau ngày bắt đầu/);
  assert.match((form({ driveFolderUrl: "javascript:alert(1)" }) as { error: string }).error, /Drive/);
  // Mã PO chỉ giữ cho quy trình PO.
  assert.equal((form({ poNumber: "C-1" }) as { poNumber: string | null }).poNumber, null);
  assert.equal((form({ process: "PO", poNumber: "c-1" }) as { poNumber: string | null }).poNumber, "C-1");
});

test("XML invoices are accepted for dossiers only", () => {
  const xml = { name: "hoa-don.xml", type: "text/xml", size: 2000 };
  assert.throws(() => validateUploadMeta(xml), /Chỉ hỗ trợ/);
  assert.equal(validateUploadMeta(xml, undefined, { allowXml: true }).mimeType, "application/xml");
  const request = { name: "hoa-don.xml", mimeType: "text/xml", size: 2000 };
  assert.deepEqual(parseUploadRequest({ ...request, target: "dossier", dossierId: "d1", step: "INVOICE" }).target, {
    type: "dossier", dossierId: "d1", step: "INVOICE",
  });
  assert.throws(() => parseUploadRequest({ ...request, target: "project", projectId: "p1" }), /Chỉ hỗ trợ/);
});
