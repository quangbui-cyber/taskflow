import type { Workbook, Worksheet, Cell } from "exceljs";
import {
  daysBetween,
  dateToKey,
  normalizeUrl,
  parseMoney,
  type DateKey,
  type DossierProcess,
  type DossierStepKey,
} from "@/lib/dossiers";

/**
 * Đọc file Excel theo dõi hồ sơ (tải từ Google Sheet về, mỗi khách một tab).
 * Nhận hai kiểu bảng: theo hợp đồng ("Tên Chương trình") và theo PO ("Dự án / Hạng mục", "Mã PO").
 * Chỉ ghi những gì file nói rõ: không có ngày thì để trống ngày, chưa có số tiền thì để trống số tiền.
 */

export class DossierImportError extends Error {}

export type ImportedDossier = {
  /** Khoá của dòng để lần nhập sau không tạo trùng. */
  key: string;
  row: number;
  name: string;
  process: DossierProcess;
  poNumber: string | null;
  /** Người phụ trách ghi trong file (bảng PO): tên gọi, sẽ đối chiếu với tài khoản. */
  ownerName: string | null;
  clientContact: string | null;
  eventName: string | null;
  eventStart: DateKey | null;
  eventEnd: DateKey | null;
  netAmount: number | null;
  vatAmount: number | null;
  amount: number | null;
  driveFolderUrl: string | null;
  note: string | null;
  /** File không có cột riêng cho vướng mắc; người dùng tự ghi sau khi nhập. */
  blocker: null;
  cancelled: boolean;
  milestones: { step: DossierStepKey; doneOn: DateKey | null }[];
  invoices: { number: string | null; issuedOn: DateKey | null; amount: number }[];
  receipts: { receivedOn: DateKey | null; amount: number }[];
  links: { step: DossierStepKey; name: string; url: string }[];
};

export type ImportedSheet = { name: string; process: DossierProcess; dossiers: ImportedDossier[] };

/** So khớp tên cột, tên khách: bỏ dấu, chữ thường, chỉ giữ chữ và số. */
export function plainKey(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

// ---------- Đọc ô ----------

type RichText = { richText: { text: string }[] };

function rawValue(cell: Cell): unknown {
  const value = cell.value as unknown;
  if (value && typeof value === "object" && !(value instanceof Date)) {
    if ("result" in value) return (value as { result: unknown }).result;
    if ("formula" in value || "sharedFormula" in value || "error" in value) return null;
    if ("text" in value) return (value as { text: unknown }).text;
  }
  return value;
}

function cellText(cell: Cell | null): string {
  if (!cell) return "";
  const value = rawValue(cell);
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return dateToKey(value) ?? "";
  if (typeof value === "object") {
    return "richText" in value ? (value as RichText).richText.map((part) => part.text).join("").trim() : "";
  }
  return String(value).normalize("NFC").trim();
}

function cellMoney(cell: Cell | null): number | null {
  if (!cell) return null;
  const value = rawValue(cell);
  const amount = typeof value === "number" ? Math.round(value) : parseMoney(cellText(cell));
  return amount !== null && Number.isFinite(amount) && amount > 0 ? amount : null;
}

function cellUrl(cell: Cell | null): string | null {
  if (!cell) return null;
  const fromFormula = /HYPERLINK\(\s*"([^"]+)"/i.exec(cell.formula ?? "")?.[1];
  const url = normalizeUrl(fromFormula ?? cell.hyperlink ?? "");
  return url?.startsWith("http") ? url : null;
}

// ---------- Đọc ngày ----------

function makeDate(year: number, month: number, day: number): DateKey | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? dateToKey(date) : null;
}

/** Ngày thiếu năm ("21/12"): chọn năm cho ngày gần mốc tham chiếu nhất. */
function nearestYear(day: number, month: number, reference: DateKey): DateKey | null {
  const year = Number(reference.slice(0, 4));
  return [year - 1, year, year + 1]
    .map((candidate) => makeDate(candidate, month, day))
    .filter((value): value is DateKey => value !== null)
    .sort((a, b) => Math.abs(daysBetween(a, reference)) - Math.abs(daysBetween(b, reference)))[0] ?? null;
}

function findDate(text: string, pattern: RegExp, reference: DateKey): DateKey | null {
  const match = pattern.exec(text);
  if (!match) return null;
  const [day, month, year] = [Number(match[1]), Number(match[2]), match[3] ? Number(match[3]) : null];
  return year ? makeDate(year, month, day) : nearestYear(day, month, reference);
}

/** "2026-07-31", "13-15/11", "22–24/09/2026", "11/11, 19-20/12, 23-24/12" → ngày đầu và ngày cuối. */
export function parseEventDates(text: string, reference: DateKey): { start: DateKey | null; end: DateKey | null } {
  const iso = /^(\d{4}-\d{2}-\d{2})/.exec(text)?.[1];
  if (iso) return { start: iso, end: iso };
  const dates: DateKey[] = [];
  for (const match of text.matchAll(/(?:(\d{1,2})\s*[-–]\s*)?(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?/g)) {
    const month = Number(match[3]);
    for (const day of [match[1], match[2]]) {
      if (!day) continue;
      const date = match[4] ? makeDate(Number(match[4]), month, Number(day)) : nearestYear(Number(day), month, reference);
      if (date) dates.push(date);
    }
  }
  dates.sort();
  return { start: dates[0] ?? null, end: dates.at(-1) ?? null };
}

// ---------- Tìm bảng trong tab ----------

type Columns = (name: string, occurrence?: number) => number | null;

function findHeader(sheet: Worksheet): { row: number; process: DossierProcess; columns: Columns } | null {
  for (let row = 1; row <= Math.min(10, sheet.rowCount); row += 1) {
    const labels: { key: string; column: number }[] = [];
    sheet.getRow(row).eachCell((cell, column) => labels.push({ key: plainKey(cellText(cell)), column }));
    const has = (key: string) => labels.some((label) => label.key === key);
    const process: DossierProcess | null =
      has("du an hang muc") && has("ma po") ? "PO" : has("ten chuong trinh") ? "CONTRACT" : null;
    if (!process) continue;
    return {
      row,
      process,
      columns: (name, occurrence = 0) => labels.filter((label) => label.key === name)[occurrence]?.column ?? null,
    };
  }
  return null;
}

/** Số tiền và VAT chỉ giữ khi cộng lại đúng bằng tổng (file có dòng chỉ ghi tổng). */
function amounts(net: number | null, vat: number | null, total: number | null) {
  const amount = total ?? (net !== null ? net + (vat ?? 0) : null);
  if (amount === null || net === null) return { netAmount: null, vatAmount: null, amount };
  const difference = amount - net - (vat ?? 0);
  // File gốc tính VAT có số lẻ nên tổng có thể lệch 1–2 đồng sau khi làm tròn.
  return Math.abs(difference) <= 2
    ? { netAmount: net, vatAmount: (vat ?? 0) + difference, amount }
    : { netAmount: null, vatAmount: null, amount };
}

// ---------- Bảng theo hợp đồng ----------

function readContractRow(at: (name: string, occurrence?: number) => Cell | null, reference: DateKey) {
  const note = cellText(at("note"));
  const papers = plainKey(cellText(at("hd nghiem thu")));
  const invoiceStatus = plainKey(cellText(at("hoa don")));
  const numberCell = at("so hoa don") ?? at("hoa don", 1);
  const number = cellText(numberCell).replace(/\s*\n\s*/g, ", ");
  const paid = plainKey(cellText(at("thanh toan"))) === "da thanh toan";
  const money = amounts(cellMoney(at("so tien truoc vat")), cellMoney(at("vat")), cellMoney(at("sau vat")));
  const eventText = cellText(at("thoi gian thuc hien"));
  const event = parseEventDates(eventText, reference);

  const dated = (label: string) => findDate(note, new RegExp(`${label}\\s*(\\d{1,2})/(\\d{1,2})/(\\d{4})`, "i"), reference);
  const contract = dated("HĐ ký");
  const acceptance = dated("BBNT");
  const request = dated("DNTT");
  // Bộ hồ sơ đã gửi khách thì hợp đồng, nghiệm thu và đề nghị thanh toán đều đã có, dù file không ghi ngày.
  const sent = papers === "da gui";
  const milestones: ImportedDossier["milestones"] = [];
  if (contract || sent) milestones.push({ step: "CONTRACT", doneOn: contract });
  if (acceptance || sent) milestones.push({ step: "ACCEPTANCE", doneOn: acceptance });
  if (request || sent) milestones.push({ step: "REQUEST", doneOn: request });
  if (sent) milestones.push({ step: "SENT", doneOn: null });

  const invoices: ImportedDossier["invoices"] = [];
  if (invoiceStatus === "da xuat hoa don" && money.amount !== null) {
    const partial = parseMoney(/ho[áà]\s*đơn đã xuất\s*([\d.]+\d)/i.exec(note.normalize("NFC"))?.[1] ?? "");
    invoices.push({ number: number || null, issuedOn: null, amount: partial || money.amount });
  }

  // "13/11/2026 08:20:57 - 119.788.200", mỗi dòng một lần tiền về.
  const receipts = cellText(at("unc"))
    .split(/\n/)
    .flatMap((line): ImportedDossier["receipts"] => {
      const match = /^\s*(\d{1,2}\/\d{1,2}\/\d{4}).*?-\s*([\d.]+)\s*$/.exec(line);
      const amount = match ? parseMoney(match[2]) : null;
      return match && amount
        ? [{ receivedOn: findDate(match[1], /(\d+)\/(\d+)\/(\d+)/, reference), amount }]
        : [];
    });
  if (paid && receipts.length === 0 && money.amount !== null) receipts.push({ receivedOn: null, amount: money.amount });

  const links: ImportedDossier["links"] = [];
  const invoiceUrl = cellUrl(numberCell);
  if (invoiceUrl) {
    links.push({ step: "INVOICE", name: plainKey(number) === "nhap" ? "Hoá đơn nháp" : `Hoá đơn ${number}`.trim(), url: invoiceUrl });
  }
  const draftUrl = cellUrl(at("hoa don nhap"));
  if (draftUrl) links.push({ step: "INVOICE", name: "Hoá đơn nháp", url: draftUrl });
  const axisUrl = cellUrl(at("ho so axis vikki"));
  if (axisUrl) links.push({ step: "CONTRACT", name: "Hồ sơ Axis – Vikki", url: axisUrl });

  const extra = [
    note,
    papers.startsWith("da gui ") ? cellText(at("hd nghiem thu")) : "",
    eventText.includes(",") ? `Ngày thực hiện: ${eventText}` : "",
  ].filter(Boolean);

  return {
    process: "CONTRACT" as const,
    poNumber: null,
    ownerName: null,
    clientContact: cellText(at("nguoi phu trach")) || null,
    eventStart: event.start,
    eventEnd: event.end,
    ...money,
    driveFolderUrl: cellUrl(at("link")),
    note: extra.join("\n") || null,
    cancelled: false,
    milestones,
    invoices,
    receipts,
    links,
  };
}

// ---------- Bảng theo PO ----------

function readPoRow(at: (name: string, occurrence?: number) => Cell | null, reference: DateKey) {
  const note = cellText(at("ghi chu"));
  const poNumber = cellText(at("ma po")).toUpperCase() || null;
  const poDate = /^\d{4}-\d{2}-\d{2}$/.exec(cellText(at("ngay dat po")))?.[0] ?? null;
  const near = poDate ?? reference;
  const cancelled = plainKey(cellText(at("tien do"))) === "da huy";
  const paymentStatus = plainKey(cellText(at("thanh toan")));
  const paidAmount = cellMoney(at("da tra theo citi"));
  const paid = paidAmount !== null || paymentStatus === "da thanh toan";

  // Tổng hoá đơn trước, rồi tới số Citi đã trả, cuối cùng mới là giá trị PO (có PO ghi giá chưa VAT).
  const invoiceTotal = cellMoney(at("tong hoa don"));
  const money = amounts(
    cellMoney(at("truoc vat")),
    cellMoney(at("vat")),
    invoiceTotal ?? paidAmount ?? cellMoney(at("gia tri po"))
  );

  const invoices: ImportedDossier["invoices"] = [];
  if (!cancelled && plainKey(cellText(at("hoa don"))) === "da xuat" && money.amount !== null) {
    const link = cellText(at("link hoa don"));
    const number = cellText(at("so hoa don")) || (/^\d+$/.test(link) ? link : "");
    invoices.push({ number: number || null, issuedOn: null, amount: money.amount });
  }

  const paymentSource = cellText(at("nguon thanh toan"));
  const receipts: ImportedDossier["receipts"] = [];
  if (paid && money.amount !== null) {
    const citiDate = /^\d{4}-\d{2}-\d{2}$/.exec(cellText(at("ngay citi")))?.[0] ?? null;
    receipts.push({
      receivedOn: citiDate ?? findDate(paymentSource, /Paid\s+(\d{1,2})\/(\d{1,2})\/(\d{4})/i, near),
      amount: paidAmount ?? money.amount,
    });
  }

  const milestones: ImportedDossier["milestones"] = [];
  if (poNumber) milestones.push({ step: "PO", doneOn: poDate });
  // "Coupa 21/12: đã nộp…" là ngày kiểm tra trên Coupa, gần nhất với ngày nộp mà file có.
  const submitted = /(?<!chưa )đã nộp/i.test(note);
  const received = /Coupa xác nhận đã nhận ngày/i.test(note);
  const approvedOn = findDate(note, /Approved to Pay ngày (\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?/i, near);
  if (!cancelled && (submitted || received || approvedOn || paid)) {
    milestones.push({
      step: "COUPA",
      doneOn: submitted
        ? findDate(note, /Coupa (\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?\s*:/i, near)
        : received
          ? findDate(note, /đã nhận ngày (\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?/i, near)
          : null,
    });
  }
  if (!cancelled && (approvedOn || paid)) milestones.push({ step: "APPROVAL", doneOn: approvedOn });

  const links: ImportedDossier["links"] = [];
  const poUrl = cellUrl(at("tep po")) ?? cellUrl(at("ma po"));
  if (poUrl) links.push({ step: "PO", name: `PO ${poNumber ?? ""}`.trim(), url: poUrl });
  const invoiceText = cellText(at("link hoa don"));
  const invoiceUrl = cellUrl(at("link hoa don"));
  if (invoiceUrl) {
    const kind = plainKey(invoiceText);
    links.push(
      kind === "coupa"
        ? { step: "COUPA", name: "Hoá đơn trên Coupa", url: invoiceUrl }
        : { step: "INVOICE", name: kind === "nhap" ? "Hoá đơn nháp" : `Hoá đơn ${invoiceText}`.trim(), url: invoiceUrl }
    );
  }
  const invoiceFileUrl = cellUrl(at("tep hoa don"));
  if (invoiceFileUrl) links.push({ step: "INVOICE", name: cellText(at("tep hoa don")) || "Tệp hoá đơn", url: invoiceFileUrl });

  const event = parseEventDates(cellText(at("ngay thuc hien")), near);
  return {
    process: "PO" as const,
    poNumber,
    ownerName: cellText(at("phu trach")) || null,
    clientContact: null,
    eventStart: event.start,
    eventEnd: event.end,
    ...money,
    driveFolderUrl: cellUrl(at("ho so du an")),
    note: note || null,
    cancelled,
    milestones,
    invoices,
    receipts,
    links,
    poDate,
  };
}

/**
 * PO cùng sự kiện được đặt tên "Sự kiện – hạng mục". Gom theo phần trước dấu gạch;
 * cùng tên mà ngày đặt cách nhau hơn 90 ngày là hai đợt khác nhau.
 */
export function assignEventNames<T extends { name: string; eventName: string | null; poDate?: DateKey | null }>(rows: T[]) {
  const prefixes = new Set(rows.filter((row) => / [–-] /.test(row.name)).map((row) => row.name.split(/ [–-] /)[0].trim()));
  for (const prefix of prefixes) {
    const members = rows
      .filter((row) => row.name === prefix || row.name.startsWith(`${prefix} –`) || row.name.startsWith(`${prefix} -`))
      .sort((a, b) => (a.poDate ?? "").localeCompare(b.poDate ?? ""));
    const clusters: T[][] = [];
    for (const row of members) {
      const cluster = clusters.at(-1);
      const previous = cluster?.at(-1);
      if (cluster && previous?.poDate && row.poDate && daysBetween(previous.poDate, row.poDate) <= 90) cluster.push(row);
      else clusters.push([row]);
    }
    const groups = clusters.filter((cluster) => cluster.length > 1);
    for (const cluster of groups) {
      const month = cluster[0].poDate?.split("-").slice(0, 2).reverse().join("/");
      for (const row of cluster) row.eventName = groups.length > 1 && month ? `${prefix} ${month}` : prefix;
    }
  }
}

export function parseDossierWorkbook(workbook: Workbook, today: DateKey): ImportedSheet[] {
  const sheets: ImportedSheet[] = [];
  for (const sheet of workbook.worksheets) {
    const header = findHeader(sheet);
    if (!header) continue;
    const nameColumn = header.columns(header.process === "PO" ? "du an hang muc" : "ten chuong trinh");
    if (!nameColumn) continue;

    const rows: (ImportedDossier & { poDate?: DateKey | null })[] = [];
    const used = new Set<string>();
    for (let row = header.row + 1; row <= sheet.rowCount; row += 1) {
      const name = cellText(sheet.getRow(row).getCell(nameColumn)).replace(/\s+/g, " ");
      if (!name) continue;
      const at = (column: string, occurrence = 0) => {
        const index = header.columns(column, occurrence);
        return index ? sheet.getRow(row).getCell(index) : null;
      };
      const values = header.process === "PO" ? readPoRow(at, today) : readContractRow(at, today);
      const base = values.poNumber ? `po:${values.poNumber}` : `${plainKey(sheet.name)}:${plainKey(name)}`;
      // Hai dòng trùng tên trong cùng tab vẫn là hai hồ sơ.
      let key = base;
      for (let copy = 2; used.has(key); copy += 1) key = `${base}#${copy}`;
      used.add(key);
      rows.push({ key, row, name, eventName: null, blocker: null, ...values });
    }
    if (rows.length === 0) continue;
    if (header.process === "PO") assignEventNames(rows);
    sheets.push({
      name: sheet.name.trim(),
      process: header.process,
      dossiers: rows.map((entry) => {
        const dossier = { ...entry };
        delete dossier.poDate;
        return dossier;
      }),
    });
  }
  if (sheets.length === 0) {
    throw new DossierImportError("Không thấy bảng hồ sơ trong file. Cần có cột “Tên Chương trình” hoặc “Dự án / Hạng mục” và “Mã PO”.");
  }
  return sheets;
}

/** Tên gọi trong file ("Dự") khớp đúng một tài khoản thì gán, trùng nhiều người thì để trống. */
export function matchOwner<T extends { id: string; name: string }>(ownerName: string | null, users: T[]): T | null {
  const key = ownerName ? ownerName.normalize("NFC").trim().toLocaleLowerCase("vi") : "";
  if (!key) return null;
  const names = users.map((user) => ({ user, words: user.name.normalize("NFC").trim().toLocaleLowerCase("vi").split(/\s+/) }));
  const exact = names.filter(({ words }) => words.join(" ") === key);
  const matches = exact.length > 0 ? exact : names.filter(({ words }) => words.at(-1) === key || words[0] === key);
  return matches.length === 1 ? matches[0].user : null;
}

/** Khách trong app ứng với tên tab ("Jabil" → "Jabil Việt Nam"); nhiều khách cùng khớp thì để người dùng chọn. */
export function matchClient<T extends { id: string; name: string }>(sheetName: string, clients: T[]): T | null {
  const key = plainKey(sheetName);
  const exact = clients.filter((client) => plainKey(client.name) === key);
  if (exact.length === 1) return exact[0];
  const partial = clients.filter((client) => ` ${plainKey(client.name)} `.includes(` ${key} `));
  return partial.length === 1 ? partial[0] : null;
}

/** "C-10001234567" và "1234567" là cùng một PO. */
export function samePurchaseOrder(a: string, b: string) {
  const [left, right] = [a.replace(/\D/g, ""), b.replace(/\D/g, "")];
  if (Math.min(left.length, right.length) < 6) return false;
  return left.endsWith(right) || right.endsWith(left);
}
