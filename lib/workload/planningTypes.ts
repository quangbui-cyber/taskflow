export type RevisionPlanDates = { plannedStartOn: string | null; plannedEndOn: string | null };

export type PlanningBootstrapInput = {
  cutoverAt: Date;
  sourceCommit: string;
  auditCursor?: string | null;
};

export type PlanningBootstrapCounts = {
  tasks: number;
  revisions: number;
  unplanned: number;
  withoutAuditedStart: number;
  withAuditedStart: number;
};

export type PlanningReadiness =
  | { ok: true; runId: string; cutoverAt: Date; counts: PlanningBootstrapCounts; checksum: string }
  | { ok: false; code: "BOOTSTRAP_REQUIRED"; message: string };

export type DraftPreviewSourceVersion = {
  changeId: string;
  changeVersion: number;
  taskId: string;
  planningVersion: number;
  programId: string;
  programVersion: number;
};

export type DraftPreviewRequest = {
  changes: readonly { id: string; taskId: string; effectiveOn: string; patch: unknown }[];
  selectedIds: readonly string[];
  currentSourceVersions: readonly DraftPreviewSourceVersion[];
  actorId: string;
};

export type DraftPreview = {
  hash: string;
  coverage: "COMPLETE" | "PARTIAL" | "UNCONFIGURED";
  conflicts: readonly { changeId: string; code: string }[];
};

export type DraftPreviewProvider = (input: DraftPreviewRequest) => Promise<DraftPreview>;
