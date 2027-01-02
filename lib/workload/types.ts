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
export type WorkloadIntensity = "LIGHT" | "MEDIUM" | "HEAVY";

export type WorkloadPolicyPayload = {
  monthlyPoints: {
    tier: string;
    phase: WorkloadPhase;
    sizingRole: WorkloadRole;
    intensity: WorkloadIntensity;
    points: number | null;
  }[];
  actualCapacity: { level: WorkloadJobLevel; month: string; points: number | null }[];
  demandTemplates?: { programTypeCode: string; tier: string; phase: WorkloadPhase; level: WorkloadJobLevel; points: number | null }[];
  calendarVersionIds: string[];
  hoursToPoints: number | null;
  approvalWaitDays?: number | null;
  defaultWorkTypeCode?: string;
  defaultIntensityByRole?: Partial<Record<WorkloadRole, WorkloadIntensity>>;
  staffing: { allowedLevels: WorkloadJobLevel[] };
  onboardingTemplates: WorkloadOnboardingStep[];
  programDefaults?: WorkloadProgramEffortDefaults[];
};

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

export type WorkloadAccountingSource = "TOTAL" | "TASK";
export type WorkloadResponsibilityKind = "EXECUTE" | "COORDINATE" | "REVIEW";
export type WorkloadAssigneeKey = `PERSON:${string}` | `SLOT:${string}`;

export type WorkloadParticipationSegment = WorkloadInterval & {
  sizingRole: WorkloadRole;
  intensity: WorkloadIntensity;
  adjustmentFactor: number;
  adjustmentReason: string | null;
};

export type WorkloadAccountingInterval = WorkloadInterval & { source: WorkloadAccountingSource };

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

export type WorkloadEffortTemplateKey = {
  programTypeCode: string;
  workTypeCode: string;
  role: WorkloadRole;
  intensity: WorkloadIntensity;
  tier: string;
};

export type WorkloadTaskEffortOverride = WorkloadInterval & {
  intensity: WorkloadIntensity;
  overrideRate: number | null;
  reason: string | null;
};

export type WorkloadSupportFollowUp = "OPEN" | "CLOSED";
export type WorkloadSupportReviewKind = "NOTE" | "UNCHANGED" | "CLOSE";
export type WorkloadAssignmentRequestStatus = WorkloadRequestStatus | "CONFLICT";
export type WorkloadHandoverStatus = "PLANNED" | "APPLIED" | "NEEDS_REVIEW" | "CANCELLED";

export type WorkloadPlanProposalStatus = WorkloadRequestStatus | "CONFLICT";
export type WorkloadDraftStatus = "DRAFT" | "PARTIALLY_APPLIED" | "APPLIED" | "CANCELLED";
export type WorkloadDraftChangeKind = "PLAN" | "DEPENDENCY" | "EXECUTION_PARTY";
export type WorkloadDraftChangeStatus = "PENDING" | "APPLIED" | "CANCELLED" | "CONFLICT";
export type WorkloadPlanRevisionStatus = "APPROVED_FUTURE" | "APPLIED" | "NEEDS_REVIEW" | "CANCELLED";
export type WorkloadRevisionProvenance = "BOOTSTRAP" | "PROPOSAL" | "NEW_TASK";

export type WorkloadOnboardingStep = { level: WorkloadJobLevel; monthOffset: number } & (
  | { templateId: string; expectedCapacity: number | null }
  | { capacity: number | null }
);

export type WorkloadProgramEffortDefaults = {
  programTypeCode: string;
  tier: string;
  workTypeCode: string;
  intensityByRole: Partial<Record<WorkloadRole, WorkloadIntensity>>;
};
