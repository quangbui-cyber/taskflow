import type { ISODate, PortfolioFilters, PortfolioFocus, PortfolioStatusFilter } from "./stageAContract";
import { addDays, isISODate, todayVN } from "./timelineDates";

type FilterKey = "team" | "status" | "q" | "forecast" | "focus" | "from" | "to";
export type WorkloadSearchParams = Partial<Record<FilterKey, string | string[]>>;

const FOCUS: PortfolioFocus[] = ["running", "overdue", "launch7", "unassigned"];
const STATUS: PortfolioStatusFilter[] = ["ON_PROCESS", "PENDING", "ALL"];

/** Đọc bộ lọc từ query string; giá trị lạ bị bỏ, khoảng ngày bị giới hạn 120 ngày. */
export function parseWorkloadParams(params: WorkloadSearchParams, defaults: { from: number; to: number }): PortfolioFilters {
  const today = todayVN();
  const value = (key: FilterKey) => {
    const input = params[key];
    return typeof input === "string" ? input : input?.[0];
  };
  let from: ISODate = isISODate(params.from) ? params.from : addDays(today, defaults.from);
  let to: ISODate = isISODate(params.to) ? params.to : addDays(today, defaults.to);
  if (to < from) [from, to] = [to, from];
  if (to > addDays(from, 120)) to = addDays(from, 120);
  return {
    asOf: today,
    from,
    to,
    team: value("team")?.trim().slice(0, 120) || undefined,
    status: STATUS.find((status) => status === value("status")) ?? "ON_PROCESS",
    q: value("q")?.trim().slice(0, 80) || undefined,
    includeForecast: value("forecast") === "1",
    focus: FOCUS.find((focus) => focus === value("focus")),
  };
}

/** Giữ bộ lọc dùng chung khi đổi tab Tổng quan ↔ Lịch dự án. */
export const SHARED_FILTER_KEYS = ["team", "status", "q", "forecast"] as const;
