import type { WorkloadSourceRef } from "./types";

/** Internal projection; do not serialize this object to the browser. */
export type WorkloadSummarySource = {
  programId: string;
  label: string;
  clientName: string | null;
  teamId: string | null;
  source: WorkloadSourceRef;
};

/** Resolve from the current actor's source policies on the server. */
export type WorkloadSourceAccess = {
  canOpenProject: boolean;
  canAccessCrm: boolean;
};

export type WorkloadSourceSummary = {
  programId: string;
  label: string;
  clientName: string | null;
  teamId: string | null;
  sourceKind: WorkloadSourceRef["kind"];
  sourceId: string | null;
  href: string | null;
};

/** Explicit whitelist: source grants never follow from company-wide summary access. */
export function toWorkloadSourceSummary(
  input: WorkloadSummarySource,
  access: WorkloadSourceAccess,
): WorkloadSourceSummary {
  const projectSource = input.source.kind === "PROJECT";
  const canOpen = projectSource ? access.canOpenProject : access.canAccessCrm;
  const sourceId = input.source.kind === "PROJECT"
    ? input.source.projectId
    : input.source.kind === "OPPORTUNITY"
      ? input.source.opportunityId
      : input.source.expectedEventId;
  const prefix = projectSource ? "/projects/"
    : input.source.kind === "OPPORTUNITY" ? "/crm/opportunities/" : null;
  // ExpectedEvent has no standalone detail route: do not invent a link.
  return {
    programId: input.programId,
    label: !projectSource && !canOpen ? "Chương trình CRM" : input.label,
    clientName: !projectSource && !canOpen ? null : input.clientName,
    teamId: input.teamId,
    sourceKind: input.source.kind,
    sourceId: canOpen ? sourceId : null,
    href: canOpen && prefix ? prefix + encodeURIComponent(sourceId) : null,
  };
}
