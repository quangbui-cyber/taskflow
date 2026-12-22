/**
 * Hồ sơ thanh toán: các bước, việc tiếp theo và số tiền còn phải thu.
 * Mọi trạng thái đều suy ra từ mốc đã xong, hoá đơn và khoản thu nên không ai phải chọn trạng thái bằng tay.
 * File này không đụng tới database để dùng chung cho trang, action, nhập Excel và test.
 */

import { canViewRevenue } from "@/lib/projectPolicy";

// ---------- Quyền ----------

/** Xem và cập nhật hồ sơ: Admin, Account, Kế toán (cùng nhóm được xem doanh thu). */
export function canViewDossiers(role: string) {
  return canViewRevenue(role);
}

/** Nhập từ Excel và xoá hẳn hồ sơ: Admin, Kế toán. */
export function canManageDossiers(role: string) {
  return role === "ADMIN" || role === "ACCOUNTANT";
}

// ---------- Các bước ----------

export const DOSSIER_PROCESSES = [
  { key: "CONTRACT", label: "Theo hợp đồng" },
  { key: "PO", label: "Theo PO (Coupa)" },
] as const;
export type DossierProcess = (typeof DOSSIER_PROCESSES)[number]["key"];

export function isDossierProcess(value: unknown): value is DossierProcess {
  return value === "CONTRACT" || value === "PO";
}

export type DossierStepKey =
  | "CONTRACT"
  | "ACCEPTANCE"
  | "REQUEST"
  | "SENT"
  | "PO"
  | "COUPA"
  | "APPROVAL"
  | "INVOICE"
  | "PAYMENT";

type StepDefinition = { key: DossierStepKey; label: string; todo: string; action?: string };

const STEPS: Record<DossierProcess, StepDefinition[]> = {
  CONTRACT: [
    { key: "CONTRACT", label: "Hợp đồng", todo: "Bổ sung hợp đồng", action: "Đã ký" },
    { key: "ACCEPTANCE", label: "Nghiệm thu", todo: "Ký nghiệm thu", action: "Đã nghiệm thu" },
    { key: "REQUEST", label: "Đề nghị thanh toán", todo: "Lập đề nghị thanh toán", action: "Đã lập" },
    { key: "INVOICE", label: "Hoá đơn", todo: "Xuất hoá đơn" },
    { key: "SENT", label: "Gửi hồ sơ", todo: "Gửi hồ sơ cho khách", action: "Đã gửi" },
    { key: "PAYMENT", label: "Thu tiền", todo: "Chờ khách thanh toán" },
  ],
  PO: [
    { key: "PO", label: "Nhận PO", todo: "Bổ sung PO", action: "Đã nhận" },
    { key: "INVOICE", label: "Hoá đơn", todo: "Xuất hoá đơn" },
    { key: "COUPA", label: "Nộp Coupa", todo: "Nộp Coupa", action: "Đã nộp" },
    { key: "APPROVAL", label: "Coupa duyệt", todo: "Chờ Coupa duyệt", action: "Đánh dấu đã duyệt" },
    { key: "PAYMENT", label: "Citi trả", todo: "Chờ Citi chuyển tiền" },
  ],
};

export function dossierSteps(process: DossierProcess) {
  return STEPS[process];
}

/** Bước đánh dấu bằng tay (hoá đơn và tiền về thì tính từ số tiền). */
export function isMilestoneStep(process: DossierProcess, step: unknown): step is DossierStepKey {
  return STEPS[process].some((item) => item.key === step && Boolean(item.action));
}

export function isDossierStep(process: DossierProcess, step: unknown): step is DossierStepKey {
  return STEPS[process].some((item) => item.key === step);
}

// ---------- Tính trạng thái ----------

/** Ngày dạng "YYYY-MM-DD" để so sánh thẳng bằng chuỗi. */
export type DateKey = string;

/** Hôm nay theo giờ Việt Nam. */
export function todayKey(now = new Date()): DateKey {
  return new Date(now.getTime() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export type DossierFacts = {
  process: DossierProcess;
  amount: number | null;
  eventEnd: DateKey | null;
  blocker: string | null;
  cancelled: boolean;
  milestones: { step: string; doneOn: DateKey | null }[];
  invoices: { amount: number; issuedOn: DateKey | null }[];
  receipts: { amount: number; receivedOn: DateKey | null }[];
};

export type DossierGroup = "todo" | "wait" | "run" | "paid" | "cancelled";
export type StepState = "done" | "partial" | "current" | "open";

export type DossierStepView = { key: DossierStepKey; label: string; action?: string; state: StepState; doneOn: DateKey | null };

export type DossierSummary = {
  group: DossierGroup;
  next: string;
  steps: DossierStepView[];
  currentLabel: string;
  /** Tổng khách phải trả; chưa chốt số tiền thì lấy theo hoá đơn đã xuất. */
  expected: number | null;
  invoiced: number;
  received: number;
  /** Đã xuất hoá đơn nhưng tiền chưa về. */
  receivable: number;
  /** Phần còn phải xuất hoá đơn. */
  uninvoiced: number;
  waitingDays: number | null;
};

export function formatMoney(value: number) {
  return new Intl.NumberFormat("vi-VN").format(value);
}

export function formatDateKey(value: DateKey | null) {
  return value ? value.split("-").reverse().join("/") : "";
}

export function daysBetween(from: DateKey, to: DateKey) {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
}

const sum = (values: { amount: number }[]) => values.reduce((total, item) => total + item.amount, 0);

const latest = (values: (DateKey | null)[]) =>
  values.reduce<DateKey | null>((max, value) => (value && (!max || value > max) ? value : max), null);

export function summarizeDossier(facts: DossierFacts, today: DateKey): DossierSummary {
  const invoiced = sum(facts.invoices);
  const received = sum(facts.receipts);
  const expected = facts.amount ?? (invoiced > 0 ? invoiced : null);
  const invoiceDone = facts.invoices.length > 0 && (facts.amount === null || invoiced >= facts.amount);
  const paid = expected !== null && expected > 0 && received >= Math.max(expected, invoiced);
  const milestones = new Map(facts.milestones.map((item) => [item.step, item.doneOn]));
  const lastReceipt = latest(facts.receipts.map((item) => item.receivedOn));

  const definitions = STEPS[facts.process];
  const base = definitions.map((step): DossierStepView => {
    const view = { key: step.key, label: step.label, action: step.action };
    if (step.key === "INVOICE") {
      return {
        ...view,
        state: invoiceDone ? "done" : invoiced > 0 ? "partial" : "open",
        doneOn: latest(facts.invoices.map((item) => item.issuedOn)),
      };
    }
    if (step.key === "PAYMENT") {
      return { ...view, state: paid ? "done" : received > 0 ? "partial" : "open", doneOn: lastReceipt };
    }
    return {
      ...view,
      state: milestones.has(step.key) ? "done" : "open",
      doneOn: milestones.get(step.key) ?? null,
    };
  });

  const currentIndex = base.findIndex((step) => step.state !== "done");
  const steps = base.map((step, index) =>
    !paid && !facts.cancelled && index === currentIndex && step.state === "open" ? { ...step, state: "current" as const } : step
  );

  const totals = {
    steps,
    expected,
    invoiced,
    received,
    receivable: facts.cancelled ? 0 : Math.max(0, invoiced - received),
    uninvoiced: facts.cancelled || facts.amount === null ? 0 : Math.max(0, facts.amount - Math.max(invoiced, received)),
  };

  if (facts.cancelled) {
    return { ...totals, group: "cancelled", next: "", currentLabel: "Đã huỷ", waitingDays: null };
  }
  if (paid) {
    const next = lastReceipt ? `Thu đủ ${formatDateKey(lastReceipt)}` : "Đã thu đủ";
    return { ...totals, uninvoiced: 0, receivable: 0, group: "paid", next, currentLabel: "Đã thu đủ", waitingDays: null };
  }

  const since = latest([
    // Mốc của quy trình khác (hồ sơ từng đổi quy trình) không được tính.
    ...base.map((step) => step.doneOn),
  ]);
  const waitingDays = since && since <= today ? daysBetween(since, today) : null;
  const current = definitions[currentIndex] ?? definitions[definitions.length - 1];
  const currentLabel = current.label;

  if (facts.blocker) return { ...totals, group: "todo", next: facts.blocker, currentLabel, waitingDays };

  // Đã ký hợp đồng / nhận PO mà chương trình chưa chạy xong: chưa có gì phải làm.
  const startsWork = current.key === "ACCEPTANCE" || (facts.process === "PO" && current.key === "INVOICE" && invoiced === 0);
  if (startsWork && facts.eventEnd && facts.eventEnd >= today) {
    const what = current.key === "ACCEPTANCE" ? "Nghiệm thu" : "Xuất hoá đơn";
    return {
      ...totals,
      group: "run",
      next: `${what} sau ${formatDateKey(facts.eventEnd).slice(0, 5)}`,
      currentLabel,
      waitingDays: null,
    };
  }

  let next = current.todo;
  if (current.key === "INVOICE") {
    if (facts.amount === null) next = "Nhập số tiền, xuất hoá đơn";
    else if (invoiced > 0) next = `Xuất bổ sung hoá đơn ${formatMoney(facts.amount - invoiced)}`;
  }
  if (current.key === "PAYMENT" && received > 0) next = `Chờ thu nốt ${formatMoney(Math.max(expected ?? 0, invoiced) - received)}`;
  const group = current.key === "PAYMENT" || current.key === "APPROVAL" ? "wait" : "todo";
  return { ...totals, group, next, currentLabel, waitingDays };
}

// ---------- Đọc form ----------

export const DOSSIER_LIMITS = { name: 200, contact: 120, event: 160, po: 60, blocker: 160, note: 4000, invoiceNumber: 120, url: 1000 };
const MAX_MONEY = 999_999_999_999_999;

export function readText(value: unknown) {
  return typeof value === "string" ? value.normalize("NFC").trim() : "";
}

/** Đọc số tiền gõ kiểu Việt Nam ("12.500.000 ₫"). null = để trống, NaN = không đọc được. */
export function parseMoney(value: unknown): number | null {
  const text = readText(value).replace(/[\s₫đ]/gi, "");
  if (!text) return null;
  if (!/^\d+$|^\d{1,3}([.,]\d{3})+$/.test(text)) return Number.NaN;
  const amount = Number(text.replace(/[.,]/g, ""));
  return amount <= MAX_MONEY ? amount : Number.NaN;
}

/** Ngày "YYYY-MM-DD" có thật; null = để trống, undefined = sai. */
export function parseDateKey(value: unknown): DateKey | null | undefined {
  const text = readText(value);
  if (!text) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return undefined;
  const time = Date.parse(`${text}T00:00:00Z`);
  if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== text) return undefined;
  const year = Number(text.slice(0, 4));
  return year >= 2000 && year <= 2100 ? text : undefined;
}

export function dateFromKey(value: DateKey | null) {
  return value ? new Date(`${value}T00:00:00Z`) : null;
}

export function dateToKey(value: Date | null): DateKey | null {
  return value ? value.toISOString().slice(0, 10) : null;
}

export function normalizeUrl(value: unknown): string | null | undefined {
  const text = readText(value);
  if (!text) return null;
  if (text.length > DOSSIER_LIMITS.url) return undefined;
  try {
    const url = new URL(text);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

export type DossierInput = {
  name: string;
  process: DossierProcess;
  clientId: string;
  projectId: string | null;
  ownerId: string | null;
  clientContact: string | null;
  eventName: string | null;
  eventStart: DateKey | null;
  eventEnd: DateKey | null;
  poNumber: string | null;
  netAmount: number | null;
  vatAmount: number | null;
  amount: number | null;
  driveFolderUrl: string | null;
  blocker: string | null;
  note: string | null;
};

export function readDossierInput(formData: FormData): DossierInput | { error: string } {
  const text = (key: string) => readText(formData.get(key));
  const process = formData.get("process");
  const name = text("name").replace(/\s+/g, " ");
  if (!name) return { error: "Hãy nhập tên hồ sơ." };
  if (name.length > DOSSIER_LIMITS.name) return { error: "Tên hồ sơ quá dài." };
  if (!isDossierProcess(process)) return { error: "Hãy chọn quy trình." };
  const clientId = text("clientId");
  if (!clientId) return { error: "Hãy chọn khách hàng." };

  const limited: [string, number, string][] = [
    ["clientContact", DOSSIER_LIMITS.contact, "Đầu mối phía khách"],
    ["eventName", DOSSIER_LIMITS.event, "Sự kiện"],
    ["poNumber", DOSSIER_LIMITS.po, "Mã PO"],
    ["blocker", DOSSIER_LIMITS.blocker, "Đang vướng"],
    ["note", DOSSIER_LIMITS.note, "Ghi chú"],
  ];
  for (const [key, max, label] of limited) if (text(key).length > max) return { error: `${label} quá dài.` };

  const eventStart = parseDateKey(formData.get("eventStart"));
  const eventEndRaw = parseDateKey(formData.get("eventEnd"));
  if (eventStart === undefined || eventEndRaw === undefined) return { error: "Ngày thực hiện không hợp lệ." };
  const eventEnd = eventEndRaw ?? eventStart;
  if (eventStart && eventEnd && eventEnd < eventStart) return { error: "Ngày kết thúc phải sau ngày bắt đầu." };

  const netAmount = parseMoney(formData.get("netAmount"));
  const vatAmount = parseMoney(formData.get("vatAmount"));
  const typedTotal = parseMoney(formData.get("amount"));
  if ([netAmount, vatAmount, typedTotal].some((value) => Number.isNaN(value))) return { error: "Số tiền không hợp lệ." };
  if (netAmount === null && vatAmount !== null) return { error: "Hãy nhập số tiền trước VAT." };
  const amount = netAmount !== null ? netAmount + (vatAmount ?? 0) : typedTotal;
  if (typedTotal !== null && amount !== typedTotal) return { error: "Trước VAT cộng VAT chưa khớp với tổng." };
  if (amount === 0) return { error: "Số tiền phải lớn hơn 0." };

  const driveFolderUrl = normalizeUrl(formData.get("driveFolderUrl"));
  if (driveFolderUrl === undefined) return { error: "Link thư mục Drive không hợp lệ." };

  return {
    name,
    process,
    clientId,
    projectId: text("projectId") || null,
    ownerId: text("ownerId") || null,
    clientContact: text("clientContact") || null,
    eventName: text("eventName") || null,
    eventStart,
    eventEnd,
    poNumber: process === "PO" ? text("poNumber").toUpperCase() || null : null,
    netAmount,
    vatAmount,
    amount,
    driveFolderUrl,
    blocker: text("blocker") || null,
    note: text("note") || null,
  };
}
