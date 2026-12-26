export type EvidenceActorContext = {
  actorId: string;
  role: string;
  isMember: boolean;
  isDd: boolean;
  workspaceData?: unknown;
};

export type WorkflowRequestAccessShape = {
  id: string;
  creatorId: string;
  cashAssigneeId: string;
  steps: unknown;
  hasReaderGrant?: boolean;
};

export type WorkflowRequestEvidenceLinks = WorkflowRequestAccessShape & {
  payload?: unknown;
  paymentLines?: { evidenceManifest: unknown }[];
  hasSettlementEvidence?: boolean;
  hasCashEvidence?: boolean;
  hasActualCostApplicationEvidence?: boolean;
  hasActualCostSheetEvidence?: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function stringListIncludes(value: unknown, target: string): boolean {
  return Array.isArray(value) && value.some(item => typeof item === "string" && item === target);
}

export function extractWorkspaceAccountantId(workspaceData: unknown): string | null {
  if (!isRecord(workspaceData)) return null;
  const config = workspaceData.config;
  if (!isRecord(config)) return null;
  const accountantId = typeof config.accountantId === "string" ? config.accountantId.trim() : "";
  return accountantId || null;
}

export function extractWorkspaceEvidenceSupplements(
  workspaceData: unknown,
): { requestId: string; evidenceIds: string[] }[] {
  if (!isRecord(workspaceData) || !Array.isArray(workspaceData.evidenceSupplements)) return [];
  const supplements: { requestId: string; evidenceIds: string[] }[] = [];
  for (const item of workspaceData.evidenceSupplements) {
    if (!isRecord(item) || typeof item.requestId !== "string" || !Array.isArray(item.evidenceIds)) continue;
    const evidenceIds = item.evidenceIds.filter((id): id is string => typeof id === "string" && id.length > 0);
    if (item.requestId && evidenceIds.length > 0) {
      supplements.push({ requestId: item.requestId, evidenceIds });
    }
  }
  return supplements;
}

export function hasProjectFullEvidenceAccess(ctx: EvidenceActorContext): boolean {
  if (ctx.role === "ADMIN" || ctx.isMember || ctx.isDd) return true;
  const accountantId = extractWorkspaceAccountantId(ctx.workspaceData);
  return !!accountantId && accountantId === ctx.actorId;
}

export function isAssignedToWorkflowRequest(request: WorkflowRequestAccessShape, actorId: string): boolean {
  if (!actorId) return false;
  if (request.creatorId === actorId || request.cashAssigneeId === actorId || request.hasReaderGrant) {
    return true;
  }
  const steps = Array.isArray(request.steps) ? request.steps : [];
  return steps.some(step => isRecord(step) && step.assigneeId === actorId);
}

export function payloadReferencesEvidence(payload: unknown, evidenceId: string): boolean {
  if (!isRecord(payload) || !evidenceId) return false;
  if (stringListIncludes(payload.evidenceIds, evidenceId)) return true;
  if (payload.beneficiaryProofId === evidenceId || payload.proofId === evidenceId) return true;

  if (Array.isArray(payload.lines)) {
    for (const line of payload.lines) {
      if (!isRecord(line)) continue;
      if (stringListIncludes(line.evidenceIds, evidenceId)) return true;
      if (Array.isArray(line.evidenceManifest) && manifestReferencesEvidence(line.evidenceManifest, evidenceId)) {
        return true;
      }
    }
  }

  if (Array.isArray(payload.actualCostManifest)) {
    for (const entry of payload.actualCostManifest) {
      if (!isRecord(entry)) continue;
      if (stringListIncludes(entry.icEvidenceIds, evidenceId)) return true;
      if (stringListIncludes(entry.evidenceIds, evidenceId)) return true;
    }
  }

  return false;
}

export function manifestReferencesEvidence(manifest: unknown, evidenceId: string): boolean {
  if (!Array.isArray(manifest) || !evidenceId) return false;
  return manifest.some(item => isRecord(item) && item.id === evidenceId);
}

export function requestReferencesEvidence(input: {
  evidenceId: string;
  evidenceRequestId: string | null;
  request: WorkflowRequestEvidenceLinks;
  workspaceData?: unknown;
}): boolean {
  const { evidenceId, evidenceRequestId, request, workspaceData } = input;
  if (!evidenceId) return false;
  if (evidenceRequestId && evidenceRequestId === request.id) return true;
  if (
    request.hasSettlementEvidence
    || request.hasCashEvidence
    || request.hasActualCostApplicationEvidence
    || request.hasActualCostSheetEvidence
  ) {
    return true;
  }
  if (payloadReferencesEvidence(request.payload, evidenceId)) return true;
  if (
    Array.isArray(request.paymentLines)
    && request.paymentLines.some(line => manifestReferencesEvidence(line.evidenceManifest, evidenceId))
  ) {
    return true;
  }
  const supplements = extractWorkspaceEvidenceSupplements(workspaceData);
  return supplements.some(
    supplement => supplement.requestId === request.id && supplement.evidenceIds.includes(evidenceId),
  );
}

export function canAccessEvidenceViaWorkflowRequests(input: {
  actorId: string;
  evidenceId: string;
  evidenceRequestId: string | null;
  requests: WorkflowRequestEvidenceLinks[];
  workspaceData?: unknown;
}): boolean {
  return input.requests.some(
    request =>
      isAssignedToWorkflowRequest(request, input.actorId)
      && requestReferencesEvidence({
        evidenceId: input.evidenceId,
        evidenceRequestId: input.evidenceRequestId,
        request,
        workspaceData: input.workspaceData,
      }),
  );
}
