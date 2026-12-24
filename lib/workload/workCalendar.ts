import type { WorkCalendarVersion } from "@prisma/client";
import type { CalendarInput, ISODate, WorkCalendarDTO } from "./stageAContract";
import { addDays, isISODate, isWorkingDay } from "./timelineDates";
import type { TimelineTx } from "./timelineAccess";

export const MAX_WORKING_LAG = 366;
const MAX_CALENDAR_SCAN = 3_660;

export function normalizeCalendar(input: CalendarInput): Pick<WorkCalendarDTO, "weekdays" | "exceptions"> | null {
  if (!isISODate(input.effectiveFrom) || !Array.isArray(input.weekdays) || !Array.isArray(input.exceptions) ||
    input.weekdays.length === 0 || input.weekdays.length > 7 || input.exceptions.length > 366) return null;
  const weekdays = [...new Set(input.weekdays)].sort((a, b) => a - b);
  if (weekdays.length !== input.weekdays.length || weekdays.some((day) => !Number.isInteger(day) || day < 1 || day > 7)) return null;
  const exceptions: WorkCalendarDTO["exceptions"] = [];
  const seen = new Set<string>();
  for (const item of input.exceptions) {
    if (!item || !isISODate(item.date) || typeof item.working !== "boolean" ||
        (item.label !== null && (typeof item.label !== "string" || item.label.length > 120)) || seen.has(item.date)) return null;
    exceptions.push({ date: item.date, working: item.working, label: item.label?.trim() || null });
    seen.add(item.date);
  }
  exceptions.sort((a, b) => a.date.localeCompare(b.date));
  return { weekdays, exceptions };
}

export function toWorkCalendar(row: WorkCalendarVersion): WorkCalendarDTO | null {
  const input = {
    effectiveFrom: row.effectiveFrom.toISOString().slice(0, 10),
    weekdays: row.weekdays as CalendarInput["weekdays"],
    exceptions: row.exceptions as CalendarInput["exceptions"],
    projectId: row.projectId,
  };
  const valid = normalizeCalendar(input);
  return valid ? { ...valid, effectiveFrom: input.effectiveFrom, versionId: row.id } : null;
}

export async function resolveCalendar(tx: TimelineTx, projectId: string, onDate: ISODate, versionId?: string) {
  if (!isISODate(onDate)) return null;
  const row = await tx.workCalendarVersion.findFirst({
    where: { projectId, ...(versionId ? { id: versionId } : { effectiveFrom: { lte: new Date(onDate) } }) },
    orderBy: [{ effectiveFrom: "desc" }, { version: "desc" }],
  });
  return row ? toWorkCalendar(row) : null;
}

export function shiftWorkingBoundary(day: ISODate, lag: number, calendar: WorkCalendarDTO): ISODate | null {
  if (!isISODate(day) || !Number.isInteger(lag) || Math.abs(lag) > MAX_WORKING_LAG) return null;
  const direction = lag < 0 ? -1 : 1;
  let remaining = Math.abs(lag);
  let date = day;
  for (let step = 0; step < MAX_CALENDAR_SCAN; step++) {
    if (isWorkingDay(calendar, date)) {
      if (remaining === 0) return date;
      remaining--;
    }
    date = addDays(date, direction);
    if (!isISODate(date)) return null;
  }
  return null;
}
