import { hydrateLinePricingData } from "./pairedDraft";
import type { CompanySupplier } from "./supplierReadModel";
import { emptyFinance, type FinanceData, type IcRevision, type PairedDraft, type Quotation } from "./types";

export type PairedRouteParams = {
  quotationId?: string;
  draftId?: string;
  revisionId?: string;
  mode?: "quote" | "paired" | "ic";
  headerOnly?: boolean;
};

export type PairedFinance = {
  icSubmissionSetup?: { managerReady: boolean; accountantReady: boolean; ceoReady: boolean };
  project: {
    id: string;
    name: string;
    ownerId?: string;
    client?: { id: string; name: string } | null;
    members: { userId: string }[];
  };
  clients: { id: string; name: string }[];
  suppliers: CompanySupplier[];
  fullAccess: true;
  version: number;
  data: FinanceData;
  requests: { id: string; state: string; creatorId?: string; creatorName?: string }[];
  // Trang IC từ báo giá dùng loadFinance đầy đủ, có danh sách người dùng thay cho creatorName.
  users?: { id: string; name: string }[];
  files: { id: string; name: string; createdAt?: string }[];
  evidence: {
    id: string;
    name: string;
    requestId: string | null;
    kind: string;
    mimeType?: string;
    sha256?: string;
  }[];
};

export type PairedWorkspaceSelection = {
  data: FinanceData;
  requestIds: string[];
  resolvedQuotationId?: string;
};

export function selectWorksheetRevision(
  data: FinanceData,
  requests: { id: string; state: string }[],
  params: { mode: "quote" | "paired" | "ic"; revisionId?: string; draftRevisionId?: string; quotationId?: string },
): IcRevision | undefined {
  if (params.mode === "quote") return undefined;
  // Discard keeps the immutable revision/history, but must release implicit
  // create routes. Explicit historical viewing and effective IC stay protected.
  const candidates = data.revisions.filter(revision =>
    revision.id === params.revisionId || revision.effective
      || !requests.some(request => request.id === revision.requestId && ["WITHDRAWN", "CANCELLED"].includes(request.state)),
  );
  return candidates.find(revision => revision.id === (
    params.revisionId ?? params.draftRevisionId ?? (params.mode === "ic"
      ? candidates.find(value => value.quotationId === params.quotationId)?.id
      : data.workingRevisionId)
  ));
}

function selectedDraft(
  source: FinanceData,
  actorId: string,
  params: PairedRouteParams,
  resolvedQuotationId?: string,
  explicitRevision?: IcRevision,
) {
  const mode = params.mode ?? "paired";
  const eligible = (source.quotationDrafts ?? []).filter(draft =>
    draft.createdBy === actorId
      && (draft.workspaceMode ?? "paired") === mode
      && (!resolvedQuotationId
        || draft.sourceQuotationId === resolvedQuotationId
        || draft.latestQuotationId === resolvedQuotationId),
  );
  if (params.draftId) return eligible.find(draft => draft.id === params.draftId);
  if (explicitRevision?.pairedDraftId) {
    const linked = eligible.find(draft => draft.id === explicitRevision.pairedDraftId);
    if (linked) return linked;
  }
  if (resolvedQuotationId) return eligible.at(-1);
  if (mode === "paired") {
    return (
      (source.workingRevisionId
        ? eligible.find(draft => draft.icRevisionId === source.workingRevisionId)
        : undefined)
      ?? eligible.at(-1)
    );
  }
  return undefined;
}

function relevantRevisionIds(
  source: FinanceData,
  explicitRevision: IcRevision | undefined,
  draft: PairedDraft | undefined,
  resolvedQuotationId?: string,
) {
  const quotationRevisions = resolvedQuotationId
    ? source.revisions.filter(revision => revision.quotationId === resolvedQuotationId)
    : [];
  const preferredQuotationRevisionId = (
    quotationRevisions.find(revision => revision.effective)
    ?? quotationRevisions.at(-1)
  )?.id;
  return new Set([
    explicitRevision?.id,
    draft?.icRevisionId,
    preferredQuotationRevisionId,
    source.workingRevisionId,
  ].filter((value): value is string => Boolean(value)));
}

function selectedQuotations(source: FinanceData, resolvedQuotationId?: string) {
  const selected = new Map<string, Quotation>();
  const sourceQuotation = resolvedQuotationId
    ? source.quotations?.find(quotation => quotation.id === resolvedQuotationId)
    : undefined;
  const latest = source.quotations?.at(-1);
  if (sourceQuotation) selected.set(sourceQuotation.id, sourceQuotation);
  if (latest) selected.set(latest.id, latest);
  return [...selected.values()];
}

export function selectPairedWorkspace(
  source: FinanceData,
  actorId: string,
  params: PairedRouteParams,
): PairedWorkspaceSelection | null {
  const explicitRevision = params.revisionId
    ? source.revisions.find(revision => revision.id === params.revisionId)
    : undefined;
  if (params.revisionId && !explicitRevision) return null;

  const mode = params.mode ?? "paired";
  const resolvedQuotationId = params.quotationId
    ?? explicitRevision?.quotationId
    ?? (mode !== "paired" || params.draftId || params.revisionId ? undefined : source.quotations?.at(-1)?.id);
  if (resolvedQuotationId && !source.quotations?.some(quotation => quotation.id === resolvedQuotationId)) return null;

  const draft = selectedDraft(source, actorId, params, resolvedQuotationId, explicitRevision);
  if (params.draftId && !draft) return null;

  const revisionIds = relevantRevisionIds(source, explicitRevision, draft, resolvedQuotationId);
  const revisions = source.revisions.filter(revision => revisionIds.has(revision.id));
  const projected = hydrateLinePricingData({
    ...emptyFinance(),
    config: source.config,
    closed: source.closed,
    beneficiaries: source.beneficiaries,
    revisions,
    quotations: selectedQuotations(source, resolvedQuotationId),
    quotationDrafts: draft ? [draft] : [],
    workingRevisionId: source.workingRevisionId && revisionIds.has(source.workingRevisionId)
      ? source.workingRevisionId
      : undefined,
  });

  return {
    data: projected,
    requestIds: [...new Set(revisions.map(revision => revision.requestId))],
    resolvedQuotationId,
  };
}
