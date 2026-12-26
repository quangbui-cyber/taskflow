import type { ISODate, WorkCalendarDTO } from "./stageAContract";

/** Ngày hiện tại theo giờ Việt Nam, dạng YYYY-MM-DD. */
export function todayVN(now: Date = new Date()): ISODate {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** ISO timestamp → ngày VN. */
export function isoToDateVN(iso: string): ISODate {
  return todayVN(new Date(iso));
}

function toUTC(date: ISODate): number {
  const [y, m, d] = date.split("-").map(Number);
  const parsed = new Date(0);
  parsed.setUTCFullYear(y, m - 1, d);
  return parsed.getTime();
}

function fromUTC(ms: number): ISODate {
  return new Date(ms).toISOString().slice(0, 10);
}

export function isISODate(value: unknown): value is ISODate {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  if (value.startsWith("0000-")) return false;
  return fromUTC(toUTC(value)) === value;
}

export function addDays(date: ISODate, days: number): ISODate {
  return fromUTC(toUTC(date) + days * 86_400_000);
}

/** b - a theo ngày. */
export function diffDays(a: ISODate, b: ISODate): number {
  return Math.round((toUTC(b) - toUTC(a)) / 86_400_000);
}

export function eachDay(from: ISODate, to: ISODate): ISODate[] {
  const days: ISODate[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
  return days;
}

/** ISO weekday 1..7. */
export function isoWeekday(date: ISODate): number {
  const day = new Date(toUTC(date)).getUTCDay();
  return day === 0 ? 7 : day;
}

export function startOfWeek(date: ISODate): ISODate {
  return addDays(date, 1 - isoWeekday(date));
}

export function startOfMonth(date: ISODate): ISODate {
  return `${date.slice(0, 7)}-01`;
}

export function endOfMonth(date: ISODate): ISODate {
  const [y, m] = date.split("-").map(Number);
  return fromUTC(Date.UTC(y, m, 0));
}

/** null khi chưa có lịch làm việc: không tự giả định Thứ Hai–Thứ Sáu. */
export function isWorkingDay(calendar: WorkCalendarDTO | null, date: ISODate): boolean | null {
  if (!calendar) return null;
  const exception = calendar.exceptions.find((item) => item.date === date);
  if (exception) return exception.working;
  return calendar.weekdays.includes(isoWeekday(date));
}

const WEEKDAY_SHORT = ["", "T2", "T3", "T4", "T5", "T6", "T7", "CN"];

export function weekdayShort(date: ISODate): string {
  return WEEKDAY_SHORT[isoWeekday(date)];
}

export function formatDayMonth(date: ISODate): string {
  const [, m, d] = date.split("-");
  return `${Number(d)}/${Number(m)}`;
}

export function formatRange(start: ISODate | null, end: ISODate | null): string {
  if (!start || !end) return "Chưa có lịch";
  if (start === end) return formatDayMonth(start);
  return `${formatDayMonth(start)} – ${formatDayMonth(end)}`;
}

export function rangeOverlaps(aStart: ISODate, aEnd: ISODate, bStart: ISODate, bEnd: ISODate): boolean {
  return aStart <= bEnd && bStart <= aEnd;
}

/** W-56: nhãn đếm ngược theo ngày lịch, chỉ hiển thị. D-12, D-day, D+3. */
export function countdownLabel(asOf: ISODate, eventDate: ISODate): string {
  const days = diffDays(asOf, eventDate);
  if (days === 0) return "D-day";
  return days > 0 ? `D-${days}` : `D+${-days}`;
}

/** W-56: ngày sự kiện sắp tới gần nhất, hết thì ngày đã qua gần nhất. */
export function pickEventDate(asOf: ISODate, dates: ISODate[]): ISODate | null {
  if (dates.length === 0) return null;
  const sorted = [...dates].sort();
  return sorted.find((date) => date >= asOf) ?? sorted[sorted.length - 1];
}

/** W-55: ngày của offset so với ngày sự kiện, lùi khỏi ngày nghỉ (offset 0 giữ nguyên). */
export function templateDate(eventDate: ISODate, offset: number, calendar: WorkCalendarDTO | null): { date: ISODate; shifted: boolean } {
  let date = addDays(eventDate, offset);
  if (offset === 0) return { date, shifted: false };
  let shifted = false;
  for (let guard = 0; guard < 14 && isWorkingDay(calendar, date) === false; guard++) {
    date = addDays(date, -1);
    shifted = true;
  }
  return { date, shifted };
}

/** Nhãn offset: T-45, D-day, D+7. */
export function offsetLabel(offset: number): string {
  if (offset === 0) return "D-day";
  return offset < 0 ? `T${offset}` : `D+${offset}`;
}

/** W-63: nhãn hạn bước so với ngày neo của việc cha: H-5, H, H+3. */
export function stepOffsetLabel(offset: number): string {
  if (offset === 0) return "H";
  return offset < 0 ? `H${offset}` : `H+${offset}`;
}
