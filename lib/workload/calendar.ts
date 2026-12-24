import { endOfMonth, startOfMonth, startOfWeek } from "./timelineDates";

export type WorkloadPeriod = "day" | "week" | "month";

export function calendarDaysInMonth(on: string) {
  return Number(endOfMonth(on).slice(-2));
}

export function pointsForCalendarDay(monthlyPoints: number, on: string) {
  return monthlyPoints / calendarDaysInMonth(on);
}

export function workloadPeriodStart(on: string, period: WorkloadPeriod) {
  if (period === "day") return on;
  return period === "week" ? startOfWeek(on) : startOfMonth(on);
}
