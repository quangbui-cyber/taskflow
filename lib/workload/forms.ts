import { WORKLOAD_JOB_LEVELS, WORKLOAD_ROLES, type WorkloadIntensity, type WorkloadJobLevel, type WorkloadParticipationSegment } from "./types";
import { isISODate } from "./timelineDates";

export type ParticipationFormRow = {
  startsOn: string;
  endsOn: string;
  sizingRole: string;
  intensity: string;
  factor: string;
  reason: string;
};

export const intensityLabels: Record<WorkloadIntensity, string> = { LIGHT: "Nhẹ", MEDIUM: "Vừa", HEAVY: "Nặng" };
export const roleLabels = { LEAD: "Chạy chính", SUPPORT: "Hỗ trợ", SUPERVISE: "Giám sát" } as const;
export const responsibilityLabels = { EXECUTE: "Thực hiện", COORDINATE: "Điều phối", REVIEW: "Rà soát" } as const;

export function balanceJobLevel(value: string): WorkloadJobLevel | undefined {
  return WORKLOAD_JOB_LEVELS.find((level) => level === value);
}

export function parseParticipationRows(rows: readonly ParticipationFormRow[]): WorkloadParticipationSegment[] | null {
  const valid: WorkloadParticipationSegment[] = [];
  for (const row of rows) {
    const sizingRole = WORKLOAD_ROLES.find((role) => role === row.sizingRole);
    const intensity = (Object.keys(intensityLabels) as WorkloadIntensity[]).find((item) => item === row.intensity);
    const adjustmentFactor = Number(row.factor);
    if (!isISODate(row.startsOn) || !isISODate(row.endsOn) || row.startsOn > row.endsOn ||
      !sizingRole || !intensity || !Number.isFinite(adjustmentFactor) || adjustmentFactor <= 0 ||
      (adjustmentFactor !== 1 && !row.reason.trim())) return null;
    valid.push({ startsOn: row.startsOn, endsOn: row.endsOn, sizingRole, intensity,
      adjustmentFactor, adjustmentReason: row.reason.trim() || null });
  }
  return valid;
}
