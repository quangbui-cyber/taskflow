/** Business roles are independent of User.role and ProjectMember.role. */
export const WORKLOAD_JOB_LEVELS = ["AD", "AM", "AS", "AE", "AI", "OPS"] as const;
export const WORKLOAD_ROLES = ["LEAD", "SUPPORT", "SUPERVISE"] as const;
export const WORKLOAD_PHASES = ["BIDDING", "DELIVERY"] as const;
export const WORKLOAD_LOAD_LAYERS = ["CONFIRMED", "BIDDING", "FORECAST"] as const;
export const WORKLOAD_REQUEST_STATUSES = [
  "PENDING", "APPROVED", "REJECTED", "CANCELLED",
] as const;

export type WorkloadJobLevel = (typeof WORKLOAD_JOB_LEVELS)[number];
export type WorkloadRole = (typeof WORKLOAD_ROLES)[number];
export type WorkloadPhase = (typeof WORKLOAD_PHASES)[number];
export type WorkloadLoadLayer = (typeof WORKLOAD_LOAD_LAYERS)[number];
export type WorkloadRequestStatus = (typeof WORKLOAD_REQUEST_STATUSES)[number];

export type WorkloadSourceRef =
  | { kind: "PROJECT"; projectId: string }
  | { kind: "OPPORTUNITY"; opportunityId: string }
  | { kind: "EXPECTED_EVENT"; expectedEventId: string };

/** Dates are YYYY-MM-DD in the business calendar; validation belongs at entry points. */
export type WorkloadInterval = { startsOn: string; endsOn: string };

/** Each co-lead is a separate slot and keeps their full configured point weight. */
export type WorkloadAssignee =
  | { kind: "PERSON"; userId: string }
  | { kind: "PLACEHOLDER"; slotId: string; requiredLevel: WorkloadJobLevel };

export type WorkloadAssignmentInput = WorkloadInterval & {
  programId: string;
  assignee: WorkloadAssignee;
  phase: WorkloadPhase;
  role: WorkloadRole;
  requiredLevel: WorkloadJobLevel;
  adjustmentFactor: number;
  adjustmentReason: string | null;
  expectedVersion: number;
};

/** Unknown or partial data must never masquerade as a measured zero. */
export type WorkloadCoverage =
  | { status: "COMPLETE"; missingItems: 0 }
  | { status: "PARTIAL" | "UNCONFIGURED"; missingItems: number };
