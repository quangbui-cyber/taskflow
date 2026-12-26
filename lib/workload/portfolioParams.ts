import type { ISODate, PortfolioFilters, PortfolioFocus, PortfolioStatusFilter } from "./stageAContract";
import { addDays, isISODate, todayVN } from "./timelineDates";

export type WorkloadSearchParams = {
  team?: string;
  status?: string;
  q?: string;
  forecast?: string;
  focus?: string;
  from?: string;
  to?: string;
};

const FOCUS: PortfolioFocus[] = ["running", "overdue", "launch7", "unassigned"];
const STATUS: PortfolioStatusFilter[] = ["ON_PROCESS", "PENDING", "ALL"];

/** Đọc bộ lọc từ query string; giá trị lạ bị bỏ, khoảng ngày bị giới hạn 120 ngày. */
export function parseWorkloadParams(params: WorkloadSearchParams, defaults: { from: number; to: number }): PortfolioFilters {
  const today = todayVN();
  let from: ISODate = isISODate(params.from) ? params.from : addDays(today, defaults.from);
  let to: ISODate = isISODate(params.to) ? params.to : addDays(today, defaults.to);
  if (to < from) [from, to] = [to, from];
  if (to > addDays(from, 120)) to = addDays(from, 120);
  return {
    asOf: today,
    from,
    to,
    team: params.team?.trim() || undefined,
    status: STATUS.includes(params.status as PortfolioStatusFilter) ? (params.status as PortfolioStatusFilter) : "ON_PROCESS",
    q: params.q?.trim().slice(0, 80) || undefined,
    includeForecast: params.forecast === "1",
    focus: FOCUS.includes(params.focus as PortfolioFocus) ? (params.focus as PortfolioFocus) : undefined,
  };
}

/** Giữ bộ lọc dùng chung khi đổi tab Tổng quan ↔ Lịch dự án. */
export const SHARED_FILTER_KEYS = ["team", "status", "q", "forecast"] as const;
