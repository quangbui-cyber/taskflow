import { isISODate } from "./timelineDates";
import { WORKLOAD_ROLES, type WorkloadInterval, type WorkloadParticipationSegment } from "./types";

export const workloadFailure = {
  INVALID: { ok: false, code: "INVALID", message: "Dữ liệu Workload không hợp lệ" },
  FORBIDDEN: { ok: false, code: "FORBIDDEN", message: "Bạn không có quyền thực hiện thao tác này" },
  STALE: { ok: false, code: "STALE", message: "Dữ liệu đã thay đổi. Hãy tải lại trước khi lưu" },
  PERIOD_LOCKED: { ok: false, code: "PERIOD_LOCKED", message: "Kỳ đã khóa" },
  INSUFFICIENT_COVERAGE: { ok: false, code: "INSUFFICIENT_COVERAGE", message: "Cần bổ sung dữ liệu trước khi đổi nguồn tính." },
  TOTAL_NOT_CONFIGURED: { ok: false, code: "TOTAL_NOT_CONFIGURED", message: "Cần cấu hình định mức tổng cho đủ kỳ còn lại." },
} as const;

export function workloadId(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && value.length <= 160;
}

export function workloadVersion(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value < 2_147_483_647;
}

export function workloadInterval(value: WorkloadInterval) {
  return value && isISODate(value.startsOn) && isISODate(value.endsOn) && value.startsOn <= value.endsOn;
}

export function orderedSegments(segments: readonly WorkloadParticipationSegment[], effectiveOn: string) {
  if (!isISODate(effectiveOn) || !Array.isArray(segments) || segments.length > 200 || !segments.every((segment) =>
    workloadInterval(segment) && segment.startsOn >= effectiveOn &&
    WORKLOAD_ROLES.includes(segment.sizingRole) && ["LIGHT", "MEDIUM", "HEAVY"].includes(segment.intensity) &&
    Number.isFinite(segment.adjustmentFactor) && segment.adjustmentFactor >= 0.0001 && segment.adjustmentFactor < 100_000_000 &&
    Number(segment.adjustmentFactor.toFixed(4)) === segment.adjustmentFactor &&
    (segment.adjustmentReason === null || typeof segment.adjustmentReason === "string") &&
    (segment.adjustmentFactor === 1 || !!segment.adjustmentReason?.trim())
  )) return null;
  const ordered = [...segments].sort((a, b) => a.startsOn.localeCompare(b.startsOn));
  return ordered.every((segment, i) => i === 0 || ordered[i - 1].endsOn < segment.startsOn) ? ordered : null;
}

export function workloadDate(day: string) {
  return new Date(day + "T00:00:00Z");
}

export function workloadDay(date: Date) {
  return date.toISOString().slice(0, 10);
}
