/**
 * Đọc tab Tasklist của Master File (Google Sheet) thành cây nhóm/việc cho Gantt.
 * Thuần, không gọi mạng hay DB, để test được bằng mảng giá trị như Sheets API trả về (FORMATTED_VALUE).
 *
 * Quyết định GS-01..07 (.planning/research/gsheet-masterfile-sync-2026-12-20/RESEARCH.md):
 * - GS-03: bố cục cột mặc định theo template OCBS x OCBC, cho sửa từng cột.
 * - GS-05: bỏ qua cột nhãn (C).
 * - Cột khóa (A) giữ mã liên kết dòng ↔ app, không dùng số dòng hay tên việc.
 */

export type SheetColumn = string; // chữ cột A1, vd. "A", "AB"

export type MasterfileColumnMap = {
  key: SheetColumn;
  code: SheetColumn;
  title: SheetColumn;
  details: SheetColumn;
  party: SheetColumn;
  person: SheetColumn;
  status: SheetColumn;
  start: SheetColumn;
  end: SheetColumn;
};

export const DEFAULT_COLUMN_MAP: MasterfileColumnMap = {
  key: "A", code: "B", title: "D", details: "E", party: "F", person: "G", status: "H", start: "I", end: "J",
};

export const COLUMN_FIELDS = ["key", "code", "title", "details", "party", "person", "status", "start", "end"] as const;

/** Tên bên của công ty trong cột PIC. Có tên này (kể cả "Client & GA") thì việc thuộc công ty. */
export const DEFAULT_COMPANY_ALIASES = ["GA"];

export const ROW_KEY_PATTERN = /^MS-[A-Z0-9]{8}$/;

export type ParsedStatus = "TODO" | "IN_PROGRESS" | "DONE";

export type ParsedGroup = {
  ref: string;
  row: number;
  code: string;
  name: string;
  parentRef: string | null;
  key: string | null;
};

export type ParsedTask = {
  ref: string;
  row: number;
  groupRef: string | null;
  title: string;
  description: string | null;
  partyText: string | null;
  executionParty: "COMPANY" | "CLIENT";
  externalPartyName: string | null;
  personName: string | null;
  status: ParsedStatus;
  start: string | null;
  end: string | null;
  key: string | null;
  /** Dòng nhóm có kèm người/ngày, vd. "4.1 Video clip OCBS Vision": tạo thêm một việc cùng tên. */
  fromGroupRow: boolean;
};

export type ParseIssue = { row: number | null; level: "error" | "warning"; message: string };

export type ParsedMasterfile = {
  headerRow: number;
  projectName: string | null;
  clientName: string | null;
  eventDate: string | null;
  eventLabel: string | null;
  groups: ParsedGroup[];
  tasks: ParsedTask[];
  issues: ParseIssue[];
};

export function columnIndex(column: SheetColumn): number {
  const letters = column.trim().toUpperCase();
  if (!/^[A-Z]{1,3}$/.test(letters)) return -1;
  let index = 0;
  for (const char of letters) index = index * 26 + (char.charCodeAt(0) - 64);
  return index - 1;
}

export function normalizeColumnMap(input: unknown): MasterfileColumnMap | null {
  const source = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const map = { ...DEFAULT_COLUMN_MAP };
  for (const field of COLUMN_FIELDS) {
    const value = source[field];
    if (value === undefined) continue;
    if (typeof value !== "string" || columnIndex(value) < 0 || columnIndex(value) > 200) return null;
    map[field] = value.trim().toUpperCase();
  }
  const used = COLUMN_FIELDS.map((field) => map[field]);
  return new Set(used).size === used.length ? map : null;
}

const clean = (value: unknown) => (typeof value === "string" ? value : value == null ? "" : String(value))
  .replace(/\r\n?/g, "\n").replace(/[ \t\u00a0]+/g, " ").split("\n").map((line) => line.trim()).join("\n").trim();
const fold = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/gi, "d").toLowerCase().trim();

/** dd/MM/yyyy, d/M/yyyy, dd-MM-yyyy hoặc yyyy-MM-dd → YYYY-MM-DD; null nếu không phải ngày hợp lệ. */
export function parseSheetDate(raw: string): string | null {
  const value = raw.trim();
  let day: number, month: number, year: number;
  let match = value.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (match) [day, month, year] = [Number(match[1]), Number(match[2]), Number(match[3])];
  else if ((match = value.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  else return null;
  if (year < 2000 || year > 2100) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.toISOString().slice(0, 10);
}

export function parseSheetStatus(raw: string): ParsedStatus | null {
  const value = fold(raw);
  if (!value || ["todo", "to do", "chua", "chua lam", "not started", "pending"].includes(value)) return "TODO";
  if (["doing", "in progress", "dang lam", "dang thuc hien", "wip"].includes(value)) return "IN_PROGRESS";
  if (["done", "xong", "hoan thanh", "da xong", "completed", "complete"].includes(value)) return "DONE";
  return null;
}

export function classifyParty(raw: string, companyAliases = DEFAULT_COMPANY_ALIASES) {
  const text = clean(raw);
  if (!text) return { executionParty: "COMPANY" as const, externalPartyName: null };
  const tokens = fold(text).split(/[^a-z0-9]+/).filter(Boolean);
  const aliases = companyAliases.map(fold);
  if (tokens.some((token) => aliases.includes(token))) return { executionParty: "COMPANY" as const, externalPartyName: null };
  return { executionParty: "CLIENT" as const, externalPartyName: text.slice(0, 160) };
}

const LABELS: Record<string, "projectName" | "clientName" | "eventDate"> = {
  "du an": "projectName", "project": "projectName",
  "khach hang": "clientName", "client": "clientName",
  "ngay to chuc": "eventDate", "ngay su kien": "eventDate", "event date": "eventDate",
};

function readMeta(rows: string[][], headerRow: number) {
  const meta: { projectName: string | null; clientName: string | null; eventDate: string | null; eventLabel: string | null } = {
    projectName: null, clientName: null, eventDate: null, eventLabel: null,
  };
  for (let r = 0; r < headerRow; r++) {
    const row = rows[r] ?? [];
    for (let c = 0; c < row.length; c++) {
      const field = LABELS[fold(clean(row[c]))];
      if (!field || meta[field === "eventDate" ? "eventLabel" : field]) continue;
      const value = row.slice(c + 1).map(clean).find(Boolean) ?? null;
      if (!value) continue;
      if (field === "eventDate") {
        meta.eventLabel = value;
        const date = value.match(/\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{4}-\d{1,2}-\d{1,2}/);
        meta.eventDate = date ? parseSheetDate(date[0]) : null;
      } else meta[field] = value;
    }
  }
  return meta;
}

function findHeaderRow(rows: string[][], map: MasterfileColumnMap) {
  const code = columnIndex(map.code), title = columnIndex(map.title);
  for (let r = 0; r < Math.min(rows.length, 60); r++) {
    const row = rows[r] ?? [];
    if (fold(clean(row[code])) === "stt" && ["task", "cong viec", "viec", "hang muc"].includes(fold(clean(row[title])))) return r;
  }
  return -1;
}

/**
 * `rows[i]` là dòng sheet thứ i + 1, bắt đầu từ cột A (như values.get với dải bắt đầu từ A1).
 */
export function parseMasterfile(
  rows: string[][], map: MasterfileColumnMap = DEFAULT_COLUMN_MAP, companyAliases = DEFAULT_COMPANY_ALIASES,
): ParsedMasterfile {
  const issues: ParseIssue[] = [];
  const headerIndex = findHeaderRow(rows, map);
  if (headerIndex < 0) {
    return {
      headerRow: 0, projectName: null, clientName: null, eventDate: null, eventLabel: null, groups: [], tasks: [],
      issues: [{ row: null, level: "error", message: "Không tìm thấy dòng tiêu đề có STT và TASK. Kiểm tra lại tab và các cột." }],
    };
  }
  const meta = readMeta(rows, headerIndex);
  if (meta.eventLabel && !meta.eventDate) issues.push({ row: null, level: "warning", message: "Không đọc được ngày tổ chức, chưa tạo mốc sự kiện." });
  const at = (row: string[], column: SheetColumn) => clean(row[columnIndex(column)]);
  const groups: ParsedGroup[] = [];
  const tasks: ParsedTask[] = [];
  const groupByCode = new Map<string, ParsedGroup>();
  const seenKeys = new Map<string, number>();
  let currentGroup: ParsedGroup | null = null;

  const readKey = (row: string[], rowNumber: number) => {
    const key = at(row, map.key);
    if (!key) return { key: null, blocked: false };
    if (!ROW_KEY_PATTERN.test(key)) {
      issues.push({ row: rowNumber, level: "error", message: `Ô ${map.key}${rowNumber} đang có dữ liệu khác, không dùng làm mã liên kết được.` });
      return { key: null, blocked: true };
    }
    const prior = seenKeys.get(key);
    if (prior) {
      issues.push({ row: rowNumber, level: "error", message: `Mã liên kết trùng với dòng ${prior} (có thể do sao chép dòng). Xóa ô ${map.key}${rowNumber} rồi xem trước lại.` });
      return { key: null, blocked: true };
    }
    seenKeys.set(key, rowNumber);
    return { key, blocked: false };
  };

  const taskFields = (row: string[], rowNumber: number, title: string) => {
    const partyText = at(row, map.party) || null;
    const party = classifyParty(partyText ?? "", companyAliases);
    const rawStatus = at(row, map.status);
    let status = parseSheetStatus(rawStatus);
    if (!status) {
      issues.push({ row: rowNumber, level: "warning", message: `Trạng thái "${rawStatus}" chưa hiểu, nhập là Chưa làm.` });
      status = "TODO";
    }
    const rawStart = at(row, map.start), rawEnd = at(row, map.end);
    let start = rawStart ? parseSheetDate(rawStart) : null;
    let end = rawEnd ? parseSheetDate(rawEnd) : null;
    if ((rawStart && !start) || (rawEnd && !end)) {
      issues.push({ row: rowNumber, level: "warning", message: `Ngày của "${title}" sai định dạng, nhập không có lịch.` });
      start = end = null;
    } else if (start && end && start > end) {
      issues.push({ row: rowNumber, level: "warning", message: `"${title}" có ngày bắt đầu sau ngày kết thúc, nhập không có lịch.` });
      start = end = null;
    } else if (!start !== !end) {
      start = end = start ?? end;
    }
    const description = at(row, map.details) || null;
    return {
      title: title.slice(0, 300), description: description?.slice(0, 5000) ?? null, partyText,
      ...party, personName: at(row, map.person) || null, status, start, end,
    };
  };

  for (let r = headerIndex + 1; r < rows.length; r++) {
    const row = rows[r] ?? [];
    const rowNumber = r + 1;
    const code = at(row, map.code).replace(/\.$/, "");
    const title = at(row, map.title).replace(/\n+/g, " ");
    if (!code && !title) continue;
    if (code && !/^\d+(\.\d+)*$/.test(code)) {
      if (!title) continue;
      issues.push({ row: rowNumber, level: "warning", message: `STT "${code}" không đúng dạng 1, 1.1; coi dòng này là việc.` });
    }
    const isGroup = /^\d+(\.\d+)*$/.test(code);
    if (isGroup && !title) {
      issues.push({ row: rowNumber, level: "warning", message: `Nhóm ${code} chưa có tên, bỏ qua.` });
      continue;
    }
    const { key, blocked } = readKey(row, rowNumber);
    if (blocked) continue;
    if (isGroup) {
      const parentCode = code.includes(".") ? code.slice(0, code.lastIndexOf(".")) : null;
      const parent = parentCode ? groupByCode.get(parentCode) ?? null : null;
      if (parentCode && !parent) issues.push({ row: rowNumber, level: "warning", message: `Không thấy nhóm ${parentCode} phía trên, ${code} được đặt ở cấp ngoài cùng.` });
      if (groupByCode.has(code)) issues.push({ row: rowNumber, level: "warning", message: `STT ${code} lặp lại, các việc phía dưới theo nhóm mới nhất.` });
      const group: ParsedGroup = { ref: `g${rowNumber}`, row: rowNumber, code, name: title.slice(0, 120), parentRef: parent?.ref ?? null, key };
      groups.push(group);
      groupByCode.set(code, group);
      currentGroup = group;
      const hasTaskData = [map.person, map.status, map.start, map.end].some((column) => at(row, column));
      if (hasTaskData) tasks.push({ ref: `t${rowNumber}`, row: rowNumber, groupRef: group.ref, key, fromGroupRow: true, ...taskFields(row, rowNumber, title) });
      continue;
    }
    tasks.push({ ref: `t${rowNumber}`, row: rowNumber, groupRef: currentGroup?.ref ?? null, key, fromGroupRow: false, ...taskFields(row, rowNumber, title) });
  }
  if (!tasks.length) issues.push({ row: null, level: "error", message: "Không tìm thấy việc nào dưới dòng tiêu đề." });
  return { headerRow: headerIndex + 1, ...meta, groups, tasks, issues };
}

/** Khớp tên gọi trong cột người phụ trách với người dùng: đúng tên đầy đủ, tên gọi (từ cuối) hoặc phần trước @ của email. */
export function matchPerson<T extends { id: string; name: string; email?: string | null }>(raw: string, users: readonly T[]): T | null {
  const target = fold(raw).replace(/[._-]+/g, " ").replace(/\s+/g, " ").trim();
  if (!target) return null;
  const exact = users.filter((user) => fold(user.name) === target);
  if (exact.length === 1) return exact[0];
  const words = target.split(/\s+/).length;
  const byTail = users.filter((user) => fold(user.name).split(/\s+/).slice(-words).join(" ") === target);
  if (byTail.length === 1) return byTail[0];
  const byEmail = users.filter((user) => user.email && fold(user.email.split("@")[0]).replace(/[._-]+/g, " ") === target);
  return byEmail.length === 1 ? byEmail[0] : null;
}

export function newRowKey(random: (size: number) => Uint8Array) {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return "MS-" + Array.from(random(8), (byte) => alphabet[byte % alphabet.length]).join("");
}
