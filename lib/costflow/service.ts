import "server-only";
import { randomUUID, createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { calculateLineCost, compare, decimal } from "./money";
import { closeProjectRequest, decideFinancialClose, planReopenedDossierDelta, twoWayCloseBlockers, type FinancialCloseRequestRecord, type ReopenedDossierSource, type TwoWayCloseInput } from "./reconciliation";
import { emptyFinance, type FinanceData, type IcLine, type QuotationLine, type RequestPayload } from "./types";
import { decide, validateSteps, type ApprovalStep, type Decision } from "@/lib/workflow/approval";
import { ordinaryApprovalSteps } from "./approvalChain";
import type { ProjectUpload } from "@/lib/projectFiles";
import { loadProjectFileBytesForEvidence } from "./projectFileEvidence";
import { currentPurchaseOrders } from "./budgetSources";
import { completeIcLines, draftLineIssues } from "./budgetDraft";
import { workingIcRevision } from "./budgetRevisions";
import { validateIcLineOrigins } from "./budgetLineage";
import { quotationLineAncestors } from "./budgetQuotation";
import { validateIcSubmissionEvidence, requestEvidenceIds } from "./icEvidence";
import { normalizeVendorPaymentSchedule } from "./vendorPaymentSchedule";
import { applyPairedCommand, createPairedFromQuoteDraft } from "./pairedService";
import { assertApprovalToken, correctionItems, recordApprovalEvent } from "@/lib/workflow/approvalEvents";
import { assertEligibleApprovalReceiver } from "@/lib/workflow/permissions";
import { initializeQuotationReuseDraft } from "./quotationReuse";
import { blankPairedRow, deleteOwnedQuotationDraft, hydrateLinePricingData } from "./pairedDraft";
import { normalizeParameterBinding, parameterFinalizationIssues } from "./quotationParameters";
import { effectiveBaseline, icDecisionPolicy } from "./icEffectiveness";
import { normalizePaymentDraft } from "./paymentPolicy";
import type { PaymentDraftLineInput } from "./paymentTypes";
import { diffPaymentDossiers, type PaymentDossierSnapshot, type PaymentDocumentSnapshot } from "./paymentDiff";
import { projectPaymentLedger, projectSettlementCorrectionProgress, projectSettlementObligationProgress, type BeneficiaryVerification } from "./paymentReadModel";
import { settlementObligationDirection } from "./settlementCash";
import { resolveProductionApprovedActualCost } from "./approvedActualCost";
import { ACTUAL_COST_EVIDENCE_KINDS } from "./actualCost";
import { loadActualCosts, prefetchActualCostQueries } from "./actualCostReadModel";
import { operationAssignmentIds } from "./actualCostControlCenter";
import { directionalCashProgress, approvedActualSettlementRoute, calculateSelectedAdvanceSettlement, type AdvanceSourceSelection } from "./paymentSettlement";
import { validateLiquidationAmounts } from "./customerAccounting";
import { deriveFinancialSummary } from "./financialSummary";
import { derivePersonalWork, pendingNormalizedCashRequestIds, personalWorkRequestScope } from "./personalWork";
import { deriveIcEntryAction } from "./icEntryAction";
import { dossierDecisionPreviews, paymentSubmissionPreview, operationConfirmationPreviews, cashConfirmationPreview, settlementDecisionPreviews } from "./nextStepProjection";
import { preparePaymentReplacement, releasePaymentReplacementSources, paymentAdvanceUses } from "./paymentReplacement";
import { resubmitRetainedPayment } from "./retainedPayment";
import { assertFreshSupplierVersions, paymentLineActualReferences } from "./paymentResubmission";
import { isProjectSettlementRequest } from "./projectSettlement";
import { createCustomerAcceptanceSnapshot, parseCustomerAcceptanceProjection, type CustomerAcceptanceActualInput } from "./customerAcceptanceProjection";
import { appendDigitalSigningEvent, finalizeDigitalApprovedSnapshot, requiresDigitalSignature, type DigitalSigningRole } from "@/lib/workflow/signing";
import {
  approveSettlementCorrection,
  createSettlementCorrectionVersion,
  rejectSettlementCorrection,
  requestSettlementCorrection,
  type SettlementCorrectionCapability,
} from "./settlementService";
import { sealExportSourceProjection } from "./exportSourceProjection";
import { listCompanySuppliers, parseSupplierRecipientKey, resolveSupplierId, resolveSupplierRecipient } from "./supplierReadModel";

type Actor = { id: string; role: string };
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
const text = (form: FormData, key: string) => String(form.get(key) ?? "").trim();
function requireValue(value: string, label: string) { if (!value) throw new Error(`Thiếu ${label}.`); return value; }
function positive(value: string) { if (compare(decimal(value), decimal("0")) <= 0) throw new Error("Số tiền phải lớn hơn 0."); return value; }
function bounded(value: string, label: string, max = 160) { const result = requireValue(value, label); if (result.length > max) throw new Error(`${label} quá dài.`); return result; }
function calendarDate(value: string, label: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error(`${label} không hợp lệ.`);
  const result = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(result.getTime()) || result.toISOString().slice(0, 10) !== value) throw new Error(`${label} không hợp lệ.`);
  return result;
}

type FrozenSupplierTuple = {
  recipientKey: string;
  supplierId: string;
  frozenSupplierVersionId: string;
  frozenSupplierVersion: number;
  bankAccountId: string;
  frozenBankVersionId: string;
  frozenBankVersion: number;
  accountFingerprint: string;
};

function frozenSupplierTuple(value: unknown): FrozenSupplierTuple | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  const tuple = {
    recipientKey: String(item.recipientKey ?? ""),
    supplierId: String(item.supplierId ?? ""),
    frozenSupplierVersionId: String(item.frozenSupplierVersionId ?? ""),
    frozenSupplierVersion: Number(item.frozenSupplierVersion),
    bankAccountId: String(item.bankAccountId ?? ""),
    frozenBankVersionId: String(item.frozenBankVersionId ?? ""),
    frozenBankVersion: Number(item.frozenBankVersion),
    accountFingerprint: String(item.accountFingerprint ?? ""),
  };
  return tuple.recipientKey.startsWith("SUPPLIER:")
    && tuple.supplierId
    && tuple.frozenSupplierVersionId
    && Number.isSafeInteger(tuple.frozenSupplierVersion)
    && tuple.bankAccountId
    && tuple.frozenBankVersionId
    && Number.isSafeInteger(tuple.frozenBankVersion)
    && tuple.accountFingerprint
    ? tuple
    : null;
}

const FINANCIAL_CLOSE_COMMANDS = new Set(["REQUEST_CLOSE_PROJECT", "REQUEST_REOPEN_PROJECT", "DECIDE_FINANCIAL_CLOSE", "CREATE_REOPENED_SETTLEMENT_VERSION"]);
const LEGACY_COSTFLOW_WRITE_COMMANDS = new Set(["BENEFICIARY", "EXPENSE", "EXPENSE_EVIDENCE", "REVISE_EXPENSE"]);

function assertLegacyExpenseReadOnly(command: string) {
  if (LEGACY_COSTFLOW_WRITE_COMMANDS.has(command)) {
    throw new Error("Dữ liệu chi phí cũ chỉ để đối chiếu. Hãy dùng danh bạ NCC toàn công ty và Bảng AC.");
  }
}

async function releaseVendorInvoiceApplications(tx: Prisma.TransactionClient, requestId: string, terminalState: "RETURNED" | "REJECTED" | "WITHDRAWN" | "CANCELLED") {
  const releasedAt = new Date();
  await tx.vendorInvoiceApplication.updateMany({
    where: { requestId, state: "ACTIVE" },
    data: { state: "RELEASED", releasedAt },
  });
  await tx.vendorInvoice.updateMany({
    where: { applications: { some: { requestId } } },
    data: { state: terminalState },
  });
}

async function paymentCorrectionDraft(tx: Prisma.TransactionClient, projectId: string, sourceId: string, creatorId: string, reason: string) {
  const reviewed = await tx.workflowRequest.findFirst({ where: { id: sourceId, projectId, module: "COSTFLOW", creatorId, state: { in: ["RETURNED", "REJECTED"] } }, include: { paymentRecipients: true, paymentLines: { orderBy: { position: "asc" } } } });
  const body = reviewed?.payload as Record<string, unknown> | undefined;
  if (!reviewed || body?.normalizedPayment !== true || !["ADVANCE", "VENDOR_PAYMENT"].includes(reviewed.kind) || !reviewed.paymentLines.length) throw new Error("Không tìm thấy hồ sơ nguồn đủ điều kiện tạo bản sửa.");
  const children = await tx.workflowRequest.findMany({ where: { projectId, parentId: reviewed.id, state: { notIn: ["WITHDRAWN", "CANCELLED"] } }, select: { id: true, state: true } });
  if (children.length === 1 && children[0].state === "DRAFT") return children[0].id;
  if (children.length) throw new Error("Hồ sơ đã có bản sửa. Mở bản mới nhất để tiếp tục.");
  const correction = await tx.workflowRequest.create({ data: { projectId, module: "COSTFLOW", kind: reviewed.kind, title: `${reviewed.title} · bản sửa`, creatorId, cashAssigneeId: reviewed.cashAssigneeId, parentId: reviewed.id, state: "DRAFT", steps: json([]), payload: json({ ...body, resubmission: { sourceRequestId: reviewed.id, sourceAttemptId: reviewed.currentAttemptId ?? "", response: reason } }) } });
  for (const row of reviewed.paymentRecipients) await tx.paymentRecipientSnapshot.create({ data: { projectId, requestId: correction.id, recipientKey: row.recipientKey, recipientType: row.recipientType, displayName: row.displayName, bankName: row.bankName, accountLast4: row.accountLast4, sourceVersion: row.sourceVersion, totalAmount: row.totalAmount } });
  for (const row of reviewed.paymentLines) await tx.paymentRequestLine.create({ data: { projectId, requestId: correction.id, stableKey: row.stableKey, position: row.position, description: row.description, amount: row.amount, icRevisionId: row.icRevisionId, icLineId: row.icLineId, sourceSnapshot: json(row.sourceSnapshot), recipientKey: row.recipientKey, evidenceManifest: json(row.evidenceManifest) } });
  return correction.id;
}

export async function assertCostFlowMutationAllowed(projectId: string, command: string) {
  const workspace = await prisma.costFlowWorkspace.findUnique({ where: { projectId }, select: { data: true } });
  const data = workspace?.data && typeof workspace.data === "object" && !Array.isArray(workspace.data) ? workspace.data as Record<string, unknown> : null;
  if (data?.closed === true && command !== "REQUEST_REOPEN_PROJECT" && command !== "DECIDE_FINANCIAL_CLOSE") {
    throw new Error("Tài chính đã đóng. CostFlow chỉ được đọc cho đến khi Quản lý duyệt mở lại.");
  }
}

function canonicalCloseHash(value: unknown) {
  const stable = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(stable).sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
    if (input && typeof input === "object") return Object.fromEntries(
      Object.entries(input as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, child]) => [key, stable(child)]),
    );
    return input;
  };
  return createHash("sha256").update(JSON.stringify(stable(value))).digest("hex");
}

type CloseSourceManifest = {
  actualCosts: Array<{ applicationId: string }>;
  advanceAllocations: Array<{ applicationId: string; cashAllocationId: string }>;
};

function closeManifest(payload: Prisma.JsonValue): { manifest: CloseSourceManifest; projectionHash: string } | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const settlement = (payload as Record<string, unknown>).settlement;
  if (!settlement || typeof settlement !== "object" || Array.isArray(settlement)) return null;
  const raw = settlement as Record<string, unknown>;
  const manifest = raw.sourceManifest;
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) return null;
  const source = manifest as Record<string, unknown>;
  if (!Array.isArray(source.actualCosts) || !Array.isArray(source.advanceAllocations) || typeof raw.projectionHash !== "string") return null;
  const actualCosts = source.actualCosts.filter((row): row is { applicationId: string } => (
    !!row && typeof row === "object" && !Array.isArray(row) && typeof (row as Record<string, unknown>).applicationId === "string"
  ));
  const advanceAllocations = source.advanceAllocations.filter((row): row is { applicationId: string; cashAllocationId: string } => (
    !!row && typeof row === "object" && !Array.isArray(row)
      && typeof (row as Record<string, unknown>).applicationId === "string"
      && typeof (row as Record<string, unknown>).cashAllocationId === "string"
  ));
  if (actualCosts.length !== source.actualCosts.length || advanceAllocations.length !== source.advanceAllocations.length) return null;
  return { manifest: { actualCosts, advanceAllocations }, projectionHash: raw.projectionHash };
}

function sameSet(left: Iterable<string>, right: Iterable<string>) {
  const a = new Set(left);
  const b = new Set(right);
  return a.size === b.size && [...a].every(value => b.has(value));
}

async function currentTwoWayCloseInput(tx: Prisma.TransactionClient, projectId: string, exactVersionId?: string): Promise<TwoWayCloseInput> {
  const dossier = await tx.projectSettlementDossier.findUnique({
    where: { projectId },
    include: {
      versions: {
        orderBy: { version: "desc" },
        include: {
          request: { select: { state: true, payload: true } },
          obligations: { include: { cashAllocations: { include: { cash: { select: { evidenceId: true } } } } } },
          locks: { select: { id: true, actualCostApplicationId: true, advanceApplicationId: true, sourceCashAllocationId: true } },
          advanceManifestRows: { select: { advanceApplicationId: true, sourceCashAllocationId: true } },
        },
      },
    },
  });
  const latestApprovedVersion = dossier?.versions.find(version => version.request.state === "APPROVED") ?? null;
  const approvedVersion = exactVersionId
    ? dossier?.versions.find(version => version.id === exactVersionId && version.request.state === "APPROVED") ?? null
    : latestApprovedVersion;
  const [liquidation, customerCash, openCorrection] = await Promise.all([
    tx.customerLiquidation.findFirst({ where: { projectId }, orderBy: { version: "desc" }, include: { evidence: { select: { id: true } } } }),
    tx.customerCashIn.findMany({ where: { projectId }, select: { amount: true } }),
    tx.settlementCorrectionAttempt.findFirst({ where: { projectId, terminalAt: null }, select: { id: true } }),
  ]);
  const payloadManifest = approvedVersion ? closeManifest(approvedVersion.request.payload) : null;
  const expectedLockSources = payloadManifest
    ? payloadManifest.manifest.actualCosts.map(source => `AC:${source.applicationId}`)
    : [];
  const expectedAdvanceLockApplications = new Set<string>();
  for (const source of payloadManifest?.manifest.advanceAllocations ?? []) {
    if (expectedAdvanceLockApplications.has(source.applicationId)) continue;
    expectedAdvanceLockApplications.add(source.applicationId);
    expectedLockSources.push(`ADVANCE:${source.applicationId}:${source.cashAllocationId}`);
  }
  const actualLockSources = (approvedVersion?.locks ?? []).flatMap(lock => lock.actualCostApplicationId
    ? [`AC:${lock.actualCostApplicationId}`]
    : lock.advanceApplicationId && lock.sourceCashAllocationId
      ? [`ADVANCE:${lock.advanceApplicationId}:${lock.sourceCashAllocationId}`]
      : []);
  const expectedAdvanceRows = payloadManifest?.manifest.advanceAllocations.map(source => `ADVANCE:${source.applicationId}:${source.cashAllocationId}`) ?? [];
  const actualAdvanceRows = (approvedVersion?.advanceManifestRows ?? []).map(row => `ADVANCE:${row.advanceApplicationId}:${row.sourceCashAllocationId}`);
  const collected = customerCash.reduce((total, row) => total + BigInt(row.amount), BigInt(0));
  const target = liquidation ? BigInt(liquidation.grossAmount) : BigInt(0);
  return {
    dossier: approvedVersion && dossier ? {
      id: dossier.id,
      versionId: approvedVersion.id,
      canonicalHash: approvedVersion.canonicalHash,
      state: "APPROVED",
      sourceCount: new Set(expectedLockSources).size,
      lockCount: new Set(actualLockSources).size,
      manifestMatchesLocks: sameSet(expectedLockSources, actualLockSources),
      persistedManifestMatches: sameSet(expectedAdvanceRows, actualAdvanceRows),
      sourceManifestHashMatches: !!payloadManifest && approvedVersion.sourceManifestHash === canonicalCloseHash(payloadManifest.manifest),
      canonicalHashMatches: !!payloadManifest && approvedVersion.canonicalHash === payloadManifest.projectionHash,
      isLatestApproved: latestApprovedVersion?.id === approvedVersion.id,
    } : null,
    obligations: (approvedVersion?.obligations ?? []).map(obligation => ({
      recipientKey: obligation.recipientKey,
      amountDue: obligation.amountDue,
      allocatedAmount: obligation.cashAllocations.reduce((total, allocation) => total + BigInt(allocation.amount), BigInt(0)).toString(),
      everyCashHasEvidence: obligation.cashAllocations.every(allocation => Boolean(allocation.cash.evidenceId)),
    })),
    customerAccounting: {
      currentLiquidation: liquidation ? { id: liquidation.id, documentNumber: liquidation.documentNumber, signedAt: liquidation.signedAt.toISOString(), evidence: liquidation.evidence } : null,
      receivable: { outstandingGross: (target - collected).toString() },
    },
    openCorrectionLifecycle: Boolean(openCorrection),
  };
}

function requestedCloseMetadata(reason: string) {
  try {
    const parsed = JSON.parse(reason) as Record<string, unknown>;
    if (typeof parsed.requesterRole === "string" && Number.isSafeInteger(parsed.expectedVersion)) return { requesterRole: parsed.requesterRole, expectedVersion: Number(parsed.expectedVersion) };
  } catch {
    // Old or externally-created events fail closed below.
  }
  throw new Error("Yêu cầu đóng/mở thiếu metadata phiên bản bất biến.");
}

const ACTUAL_COST_EVIDENCE_KIND_SET = new Set<string>(ACTUAL_COST_EVIDENCE_KINDS);

export async function loadFinance(projectId: string, actor: Actor) {
  const [activeActor, project, workspace, ddGrant, rawRequests] = await Promise.all([
    prisma.user.findFirst({ where: { id: actor.id, isActive: true }, select: { id: true, role: true } }),
    prisma.project.findUnique({
      where: { id: projectId },
      select: {
        id: true,
        name: true,
        ownerId: true,
        client: { select: { id: true, name: true } },
        members: { select: { userId: true, user: { select: { name: true, isActive: true } } } },
      },
    }),
    prisma.costFlowWorkspace.findUnique({ where: { projectId } }),
    prisma.workflowRoleGrant.findFirst({ where: { userId: actor.id, role: "AC_DD", revokedAt: null }, select: { id: true } }),
    prisma.workflowRequest.findMany({
      where: { projectId, module: "COSTFLOW" },
      include: {
        decisions: { orderBy: { createdAt: "asc" } },
        approvalEvents: { orderBy: { createdAt: "asc" } },
        signingLifecycle: { select: { mode: true, evidenceState: true } },
        readers: { where: { userId: actor.id }, select: { userId: true } },
        paymentLines: {
          orderBy: { position: "asc" },
          select: { id: true, stableKey: true, position: true, description: true, amount: true, icRevisionId: true, icLineId: true, sourceSnapshot: true, recipientKey: true, evidenceManifest: true },
        },
        paymentRecipients: {
          orderBy: { recipientKey: "asc" },
          select: { recipientKey: true, recipientType: true, displayName: true, bankName: true, accountLast4: true, sourceVersion: true, totalAmount: true },
        },
        paymentDiscussions: {
          orderBy: { createdAt: "asc" },
          select: { id: true, lineId: true, authorId: true, body: true, createdAt: true, author: { select: { name: true } } },
        },
      },
      orderBy: { createdAt: "desc" },
    }),
  ]);
  if (!activeActor || !project) return null;

  const savedData = workspace?.data ? hydrateLinePricingData(workspace.data as unknown as FinanceData) : undefined;
  const fullAccess = activeActor.role === "ADMIN" || !!ddGrant || savedData?.config.accountantId === actor.id || project.members.some(m => m.userId === actor.id);
  const rawVisible = fullAccess
    ? rawRequests
    : rawRequests.filter(r => r.readers.length > 0 || r.creatorId === actor.id || r.cashAssigneeId === actor.id || (r.steps as ApprovalStep[]).some(s => s.assigneeId === actor.id));
  if (!fullAccess && !rawVisible.length) return null;

  const visible = rawVisible.map(({ readers: _readers, paymentLines: _lines, paymentRecipients: _recipients, paymentDiscussions: _discussions, ...request }) => request);
  const visibleIds = visible.map(r => r.id);
  const normalizedPaymentRequests = rawVisible
    .filter(request => request.paymentLines.length > 0)
    .map(request => ({
      id: request.id,
      projectId: request.projectId,
      kind: request.kind,
      title: request.title,
      state: request.state,
      parentId: request.parentId,
      payload: request.payload,
      paymentLines: request.paymentLines,
      paymentRecipients: request.paymentRecipients,
      paymentDiscussions: request.paymentDiscussions,
    }));

  const readerIds = fullAccess ? [] : rawRequests.filter(r => r.readers.length > 0).map(r => r.id);
  const referencedVersions = [...new Set(normalizedPaymentRequests.flatMap(request => request.paymentLines.flatMap(line => paymentLineActualReferences(line.sourceSnapshot).map(ref => ref.versionId))))];
  // Started now, awaited with the main batch below so it adds no extra round trip.
  const paymentReferencesPromise = fullAccess ? Promise.all([
    prisma.actualCostVersion.findMany({ where: { projectId, id: { in: referencedVersions } }, include: { line: { select: { stableLineId: true, recipientKey: true, icRevisionId: true, icLineId: true } }, approvals: true, revisionLines: { select: { projectId: true, revision: { select: { projectId: true, state: true } } } } } }),
    prisma.advanceApplication.findMany({ where: { projectId }, select: { id: true, applicationRequestId: true, expenseId: true, advanceRequestId: true, advanceLineId: true, recipientKey: true, amount: true, state: true } }),
    prisma.vendorInvoiceActualCost.findMany({ where: { projectId, actualCostVersionId: { in: referencedVersions }, applications: { some: { state: "ACTIVE" } } }, select: { actualCostVersionId: true, allocatedAmount: true } }),
  ]) : Promise.resolve([[], [], []] as const);
  const supplements = (savedData?.evidenceSupplements ?? []).filter(s => fullAccess || visible.some(r => r.id === s.requestId));
  const manifestEvidenceIds = normalizedPaymentRequests.flatMap(request =>
    request.paymentLines.flatMap(line =>
      Array.isArray(line.evidenceManifest)
        ? line.evidenceManifest.flatMap(doc => (doc && typeof doc === "object" && "id" in doc && typeof doc.id === "string" ? [doc.id] : []))
        : [],
    ),
  );
  const hasSupplierSnapshots = normalizedPaymentRequests.some(request => {
    const paymentPayload = request.payload && typeof request.payload === "object" ? request.payload as Record<string, unknown> : {};
    return Array.isArray(paymentPayload.vendorSnapshots) && paymentPayload.vendorSnapshots.length > 0;
  });
  const visibleActors = new Set(visible.flatMap(r => [r.creatorId, r.cashAssigneeId, ...(r.steps as ApprovalStep[]).map(s => s.assigneeId), ...r.decisions.map(d => d.actorId)]));

  const [
    cash,
    fullEvidence,
    users,
    filesRaw,
    history,
    clients,
    supplierLookup,
    settlementDossierRaw,
    settlementRecipientSnapshots,
    prefetchedActualCosts,
    customerLiquidations,
    customerCashIns,
    rawAcceptanceSnapshots,
    exportSources,
    correction,
  ] = await Promise.all([
    prisma.costFlowCash.findMany({
      where: { projectId, ...(!fullAccess ? { requestId: { in: visibleIds } } : {}) },
      include: { normalizedAllocations: { select: { requestLineId: true, amount: true, direction: true } } },
      orderBy: { createdAt: "desc" },
    }),
    // Restricted viewers also need evidence linked from cash rows, so their
    // evidence query waits for `cash` below; full access loads it in parallel.
    fullAccess
      ? prisma.costFlowEvidence.findMany({
          where: { projectId },
          select: { id: true, name: true, kind: true, requestId: true, sha256: true, mimeType: true },
          orderBy: { createdAt: "desc" },
        })
      : Promise.resolve(null),
    prisma.user.findMany({
      where: fullAccess ? { isActive: true } : { id: { in: [...visibleActors] } },
      select: { id: true, name: true, role: true, managerId: true },
      orderBy: { name: "asc" },
    }),
    fullAccess
      ? prisma.projectFile.findMany({ where: { projectId }, select: { id: true, name: true, createdAt: true }, orderBy: { createdAt: "desc" } })
      : Promise.resolve([]),
    fullAccess
      ? prisma.costFlowHistory.findMany({ where: { projectId }, select: { id: true, actorId: true, action: true, version: true, createdAt: true }, orderBy: { version: "desc" }, take: 50 })
      : Promise.resolve([]),
    fullAccess
      ? prisma.client.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } })
      : Promise.resolve([]),
    fullAccess || hasSupplierSnapshots
      ? listCompanySuppliers(prisma, { includeHistory: false })
      : Promise.resolve([]),
    fullAccess
      ? prisma.projectSettlementDossier.findUnique({
          where: { projectId },
          include: {
            versions: {
              orderBy: { version: "desc" },
              include: {
                request: { select: { id: true, state: true, version: true, currentStep: true, currentAttemptId: true, steps: true, payload: true, cashAssigneeId: true } },
                obligations: {
                  orderBy: { recipientKey: "asc" },
                  include: {
                    locks: { select: { id: true } },
                    cashAllocations: { include: { cash: { select: { direction: true, evidenceId: true } } } },
                  },
                },
                evidence: { select: { id: true, evidenceId: true, kind: true, sha256: true, addedById: true, createdAt: true } },
                locks: { select: { id: true, actualCostApplicationId: true, advanceApplicationId: true, sourceCashAllocationId: true, lockedAt: true } },
              },
            },
          },
        })
      : Promise.resolve(null),
    fullAccess
      ? prisma.paymentRecipientSnapshot.findMany({
          where: { projectId },
          distinct: ["recipientKey"],
          orderBy: { createdAt: "desc" },
          select: { recipientKey: true, displayName: true, bankName: true, accountLast4: true },
        })
      : Promise.resolve([]),
    fullAccess
      ? prefetchActualCostQueries(projectId)
      : Promise.resolve(undefined),
    fullAccess
      ? prisma.customerLiquidation.findMany({ where: { projectId }, include: { evidence: { select: { id: true, name: true, sha256: true } } }, orderBy: { version: "asc" } })
      : Promise.resolve([]),
    fullAccess
      ? prisma.customerCashIn.findMany({ where: { projectId }, include: { evidence: { select: { id: true, name: true, sha256: true } } }, orderBy: [{ occurredAt: "asc" }, { createdAt: "asc" }] })
      : Promise.resolve([]),
    fullAccess
      ? prisma.customerAcceptanceSnapshot.findMany({
          where: { projectId },
          select: { id: true, version: true, quotationId: true, projection: true, createdAt: true },
          orderBy: { version: "desc" },
          take: 20,
        })
      : Promise.resolve([]),
    fullAccess
      ? prisma.settlementExportSourceProjection.findMany({
          where: { projectId },
          orderBy: [{ family: "asc" }, { sourceVersion: "desc" }, { createdAt: "desc" }],
          select: { id: true, family: true, sourceKind: true, sourceId: true, sourceVersion: true, projectionHash: true, signingState: true },
        })
      : Promise.resolve([]),
    fullAccess
      ? prisma.settlementCorrectionAttempt.findFirst({
          where: { projectId },
          orderBy: { createdAt: "desc" },
          include: {
            baseVersion: { include: { obligations: { include: { cashAllocations: true } } } },
            correctionVersion: { include: { request: { include: { signingLifecycle: true } }, obligations: { include: { cashAllocations: { include: { cash: true } } } } } },
            obligationPairs: true,
          },
        })
      : Promise.resolve(null),
  ]);
  const files = filesRaw.map(file => ({ ...file, createdAt: file.createdAt.toISOString() }));
  const [paymentSourceVersions, paymentAdvanceApplications, paymentInvoiceAllocations] = await paymentReferencesPromise;

  const cashEvidenceIds = cash.flatMap(item => (item.evidenceId ? [item.evidenceId] : []));
  const linkedIds = [...new Set([...requestEvidenceIds(visible, supplements), ...manifestEvidenceIds, ...cashEvidenceIds])];
  const evidence = fullEvidence ?? await prisma.costFlowEvidence.findMany({
    where: { projectId, OR: [{ requestId: { in: visibleIds } }, { id: { in: linkedIds } }] },
    select: { id: true, name: true, kind: true, requestId: true, sha256: true, mimeType: true },
    orderBy: { createdAt: "desc" },
  });
  const suppliers = fullAccess ? supplierLookup : [];
  const suppliersById = new Map(supplierLookup.map(supplier => [supplier.id, supplier]));
  const normalizedById = new Map(normalizedPaymentRequests.map(request => [request.id, request]));
  const paymentSnapshot = (request: typeof normalizedPaymentRequests[number]): PaymentDossierSnapshot => {
    const paymentPayload = request.payload && typeof request.payload === "object" ? request.payload as Record<string, unknown> : {};
    return {
      title: request.title,
      milestone: typeof paymentPayload.milestone === "string" ? paymentPayload.milestone : "",
      explanation: typeof paymentPayload.explanation === "string" ? paymentPayload.explanation : "",
      lines: request.paymentLines.map(line => ({
        stableKey: line.stableKey,
        position: line.position,
        description: line.description,
        amount: line.amount,
        icRevisionId: line.icRevisionId,
        icLineId: line.icLineId,
        recipientKey: line.recipientKey,
        documents: Array.isArray(line.evidenceManifest) ? line.evidenceManifest.filter((document): document is PaymentDocumentSnapshot => !!document && typeof document === "object" && "name" in document && typeof document.name === "string") : [],
      })),
    };
  };
  const paymentDossiers = normalizedPaymentRequests.map(request => {
    const paymentPayload = request.payload && typeof request.payload === "object" ? request.payload as Record<string, unknown> : {};
    const submittedSupplierTuples = Array.isArray(paymentPayload.vendorSnapshots)
      ? paymentPayload.vendorSnapshots.map(frozenSupplierTuple).filter((item): item is FrozenSupplierTuple => !!item)
      : [];
    const parent = request.parentId ? normalizedById.get(request.parentId) : undefined;
    return {
      requestId: request.id,
      kind: request.kind,
      title: request.title,
      state: request.state,
      milestone: typeof paymentPayload.milestone === "string" ? paymentPayload.milestone : "",
      totalAmount: typeof paymentPayload.amount === "string" ? paymentPayload.amount : "0",
      lines: request.paymentLines,
      actualSources: fullAccess ? request.paymentLines.flatMap(line => paymentLineActualReferences(line.sourceSnapshot).flatMap(ref => {
        const version = paymentSourceVersions.find(version => version.id === ref.versionId && (!ref.stableLineId || version.line.stableLineId === ref.stableLineId));
        if (!version) return [];
        return [{ stableLineId: version.line.stableLineId, versionId: version.id, version: version.version, approvalId: ref.approvalId, approvalAttemptId: ref.approvalAttemptId, description: version.description, recipientKey: version.line.recipientKey, fundingSource: version.fundingSource, icRevisionId: version.line.icRevisionId, icLineId: version.line.icLineId, amount: version.amount, approved: version.state === "APPROVED" && version.revisionLines.some(line => line.projectId === projectId && line.revision.projectId === projectId && line.revision.state === "APPROVED") && version.approvals.some(approval => approval.id === ref.approvalId && approval.attemptId === ref.approvalAttemptId && approval.action === "APPROVED"), originalRequestedAmount: line.amount, vendorInvoiceAppliedAmount: paymentInvoiceAllocations.filter(allocation => allocation.actualCostVersionId === version.id).reduce((sum, allocation) => sum + BigInt(allocation.allocatedAmount), BigInt(0)).toString() }];
      })) : [],
      advanceSources: fullAccess ? paymentAdvanceApplications.filter(application => {
        const ids = Array.isArray(paymentPayload.advanceApplicationIds) ? paymentPayload.advanceApplicationIds : [];
        const expenses = Array.isArray(paymentPayload.expenseIds) ? paymentPayload.expenseIds : [];
        return application.applicationRequestId === request.id || ids.includes(application.id) || (!application.applicationRequestId && !ids.length && application.expenseId === (expenses.length === 1 ? expenses[0] : `AC_SET:${request.id}`));
      }).map(application => ({ id: application.id, advanceRequestId: application.advanceRequestId, advanceLineId: application.advanceLineId, selectedAmount: application.amount, state: application.state })) : [],
      recipients: request.paymentRecipients.map(recipient => {
        const paidOut = cash
          .filter(item => item.requestId === request.id && item.recipientKey === recipient.recipientKey && item.direction === "OUT" && item.normalizedAllocations.length > 0)
          .reduce((total, item) => total + BigInt(item.amount), BigInt(0));
        const paidIn = cash.filter(item => item.requestId === request.id && item.recipientKey === recipient.recipientKey && item.direction === "IN" && item.normalizedAllocations.length > 0).reduce((total, item) => total + BigInt(item.amount), BigInt(0));
        const progress = directionalCashProgress({ kind: request.kind, refundDue: String(paymentPayload.refund ?? "0"), amount: recipient.totalAmount, paidIn: paidIn.toString(), paidOut: paidOut.toString() });
        return { ...recipient, ...progress, paidOutAmount: paidOut.toString(), approvedAmount: recipient.totalAmount };
      }),
      supplierSnapshots: submittedSupplierTuples.map(snapshot => {
        const currentSupplier = suppliersById.get(snapshot.supplierId);
        const currentAccount = currentSupplier?.accounts.find(account => account.id === snapshot.bankAccountId);
        const currentSupplierVersionId = currentSupplier?.version.id ?? null;
        const currentBankVersionId = currentAccount?.bankVersionId ?? null;
        const stale = currentSupplierVersionId !== snapshot.frozenSupplierVersionId || currentBankVersionId !== snapshot.frozenBankVersionId;
        return {
          ...snapshot,
          currentSupplierVersionId,
          currentSupplierVersion: currentSupplier?.version.version ?? null,
          currentBankVersionId,
          currentBankVersion: currentAccount?.version ?? null,
          verificationStatus: stale ? "STALE" as const : currentAccount?.verificationStatus ?? "UNVERIFIED" as const,
          verificationReason: currentAccount?.verificationReason ?? "",
          verificationEvidence: stale ? null : currentAccount?.verificationEvidence ?? null,
        };
      }),
      discussions: request.paymentDiscussions.map(discussion => ({ ...discussion, createdAt: discussion.createdAt.toISOString() })),
      diff: parent ? diffPaymentDossiers(paymentSnapshot(parent), paymentSnapshot(request)) : null,
    };
  });

  const settlementQueueVersion = settlementDossierRaw
    ? settlementDossierRaw.versions.find(v => v.request.state === "APPROVED" && v.locks.length > 0) ?? null
    : null;
  const settlementRecipientByKey = new Map<string, typeof settlementRecipientSnapshots[number]>();
  for (const recipient of settlementRecipientSnapshots) {
    if (!settlementRecipientByKey.has(recipient.recipientKey)) settlementRecipientByKey.set(recipient.recipientKey, recipient);
  }
  const settlementCashProjection = settlementQueueVersion && settlementDossierRaw ? {
    obligations: settlementQueueVersion.obligations.flatMap(obligation => {
      const direction = settlementObligationDirection(obligation.direction);
      if (!direction || obligation.amountDue === "0") return [];
      const snapshot = settlementRecipientByKey.get(obligation.recipientKey);
      const vendor = obligation.recipientKey.startsWith("VENDOR:") ? savedData?.beneficiaries.find(item => `VENDOR:${item.id}` === obligation.recipientKey) : undefined;
      const employee = obligation.recipientKey.startsWith("USER:") ? users.find(item => item.id === obligation.recipientKey.slice(5)) : undefined;
      return [{
        projectId,
        dossierId: settlementDossierRaw.id,
        dossierVersionId: settlementQueueVersion.id,
        requestId: settlementQueueVersion.request.id,
        obligationId: obligation.id,
        recipientKey: obligation.recipientKey,
        recipientType: obligation.recipientType,
        recipientName: snapshot?.displayName ?? vendor?.name ?? employee?.name ?? obligation.recipientKey,
        bankName: snapshot?.bankName ?? vendor?.bank ?? null,
        accountLast4: snapshot?.accountLast4 ?? (vendor?.account ? vendor.account.replace(/\D/g, "").slice(-4) || null : null),
        direction,
        amountDue: obligation.amountDue,
        locked: obligation.locks.length > 0,
        sourceKind: "SETTLEMENT" as const,
      }];
    }),
    allocations: settlementQueueVersion.obligations.flatMap(obligation => obligation.cashAllocations.map(allocation => ({
      projectId,
      dossierVersionId: settlementQueueVersion.id,
      obligationId: obligation.id,
      recipientKey: obligation.recipientKey,
      direction: allocation.cash.direction === "IN" ? "IN" as const : "OUT" as const,
      amount: allocation.amount,
      cashId: allocation.cashId,
      idempotencyKey: allocation.idempotencyKey,
      commandFingerprint: allocation.commandFingerprint,
      evidenceId: allocation.cash.evidenceId,
    }))),
  } : { obligations: [], allocations: [] };
  const settlementObligationProgress = projectSettlementObligationProgress(settlementCashProjection);
  const canManageSettlementCash = activeActor.role === "ADMIN" || (activeActor.role === "ACCOUNT"
    && project.members.some(member => member.userId === actor.id)
    && (savedData?.config.accountantId === actor.id || settlementQueueVersion?.request.cashAssigneeId === actor.id));
  const paymentLedger = projectPaymentLedger({
    normalized: normalizedPaymentRequests.map(request => ({
      requestId: request.id,
      projectId,
      kind: request.kind,
      title: request.title,
      milestone: typeof (request.payload as Record<string, unknown> | null)?.milestone === "string" ? String((request.payload as Record<string, unknown>).milestone) : "",
      approvalState: request.state,
      recipients: request.paymentRecipients.map(recipient => {
        let beneficiaryVerification: BeneficiaryVerification = recipient.recipientType === "VENDOR" ? "UNVERIFIED" : "NOT_APPLICABLE";
        if (recipient.recipientType === "VENDOR" && recipient.recipientKey.startsWith("VENDOR:")) {
          const beneficiary = savedData?.beneficiaries.find(item => `VENDOR:${item.id}` === recipient.recipientKey);
          if (beneficiary && beneficiary.version === recipient.sourceVersion && beneficiary.verifiedVersion === beneficiary.version) beneficiaryVerification = "VERIFIED";
        }
        return { recipientKey: recipient.recipientKey, recipientType: recipient.recipientType, displayName: recipient.displayName, totalAmount: recipient.totalAmount, beneficiaryVerification };
      }),
      lines: request.paymentLines.map(line => ({ id: line.id, recipientKey: line.recipientKey, amount: line.amount })),
    })),
    legacy: visible.map(request => ({ id: request.id, projectId: request.projectId, kind: request.kind, title: request.title, state: request.state, payload: request.payload })),
    cash: cash.map(item => ({ id: item.id, projectId: item.projectId, requestId: item.requestId, recipientKey: item.recipientKey, direction: item.direction, amount: item.amount, evidenceId: item.evidenceId, normalizedAllocations: item.normalizedAllocations })),
    financialCloseState: savedData?.closed ? "CLOSED" : "OPEN",
    settlement: settlementQueueVersion ? settlementCashProjection : undefined,
  });

  const latestActualCostRequest = visible.find(r => r.kind === "ACTUAL_COST_APPROVAL");
  const actualCosts = fullAccess
    ? await loadActualCosts(projectId, actor, paymentLedger, {
        activeActor,
        project,
        isDd: !!ddGrant,
        data: savedData,
        evidenceVault: evidence
          .filter(item => ACTUAL_COST_EVIDENCE_KIND_SET.has(item.kind))
          .map(({ id, name, kind, sha256 }) => ({ id, name, kind, sha256 })),
        actualCostWorkflowRequest: latestActualCostRequest
          ? { id: latestActualCostRequest.id, state: latestActualCostRequest.state }
          : null,
        knownUserNames: new Map(users.map(user => [user.id, user.name])),
        prefetched: prefetchedActualCosts,
      })
    : null;

  const { accounting: customerAccounting, ...financialSummary } = deriveFinancialSummary({
    data: savedData ?? emptyFinance(),
    liquidations: customerLiquidations.map(item => ({ id: item.id, version: item.version, documentNumber: item.documentNumber, signedAt: item.signedAt.toISOString(), netAmount: item.netAmount, vatAmount: item.vatAmount, grossAmount: item.grossAmount, evidence: item.evidence, createdAt: item.createdAt.toISOString() })),
    cashIns: customerCashIns.map(item => ({ id: item.id, liquidationId: item.liquidationId, milestone: item.milestone, occurredAt: item.occurredAt.toISOString(), amount: item.amount, reference: item.reference, evidence: item.evidence, createdAt: item.createdAt.toISOString() })),
    actualCosts: (actualCosts?.lines ?? []).map(line => ({ stableLineId: line.stableLineId, source: line.source, cost: line.cost ?? null })),
    actualCostScope: actualCosts?.controlCenter.capabilities.account || actualCosts?.controlCenter.capabilities.audit ? "PROJECT" : "RESTRICTED",
    cash,
  });
  const canManageCustomerAccounting = activeActor.role === "ADMIN" || project.members.some(item => item.userId === actor.id);
  const customerAcceptanceSnapshots = rawAcceptanceSnapshots.flatMap(snapshot => {
    const projection = parseCustomerAcceptanceProjection(snapshot.projection);
    return projection ? [{ id: snapshot.id, version: snapshot.version, quotationId: snapshot.quotationId, projection, createdAt: snapshot.createdAt.toISOString() }] : [];
  });
  const settlementDossier = settlementDossierRaw
    ? {
        ...settlementDossierRaw,
        versions: settlementDossierRaw.versions.map(version => {
          const { cashAssigneeId: _cashAssigneeId, ...requestRest } = version.request;
          return {
            ...version,
            request: requestRest,
            obligations: version.obligations.map(({ locks: _locks, cashAllocations: _allocations, ...obligation }) => obligation),
          };
        }),
      }
    : null;
  const correctionProgress = correction?.correctionVersion ? projectSettlementCorrectionProgress({
    obligations: correction.correctionVersion.obligations.flatMap(obligation => {
      const direction = settlementObligationDirection(obligation.direction);
      if (!direction || obligation.amountDue === "0") return [];
      return [{
        projectId,
        dossierId: correction.dossierId,
        dossierVersionId: correction.correctionVersion!.id,
        requestId: correction.correctionVersion!.requestId,
        obligationId: obligation.id,
        recipientKey: obligation.recipientKey,
        recipientType: obligation.recipientType,
        recipientName: obligation.recipientKey,
        bankName: null,
        accountLast4: null,
        direction,
        amountDue: obligation.amountDue,
        locked: true,
        sourceKind: "SETTLEMENT" as const,
      }];
    }),
    allocations: correction.correctionVersion.obligations.flatMap(obligation => obligation.cashAllocations.map(allocation => ({
      projectId,
      dossierVersionId: correction.correctionVersion!.id,
      obligationId: obligation.id,
      recipientKey: obligation.recipientKey,
      direction: allocation.cash.direction as "IN" | "OUT",
      amount: allocation.amount,
      cashId: allocation.cashId,
      idempotencyKey: allocation.idempotencyKey,
      commandFingerprint: allocation.commandFingerprint,
      evidenceId: allocation.cash.evidenceId,
    }))),
    pairs: correction.obligationPairs.map(pair => ({
      projectId: pair.projectId,
      correctionAttemptId: pair.correctionAttemptId,
      recoveryObligationId: pair.recoveryObligationId,
      correctedPaymentObligationId: pair.correctedPaymentObligationId,
    })),
  }) : [];
  const settlementCorrection = correction ? {
    id: correction.id,
    baseVersionId: correction.baseVersionId,
    baseVersionNumber: correction.baseVersion.version,
    baseCanonicalHash: correction.baseVersion.canonicalHash,
    capabilities: correctionScopesForRead(correction.requestedFieldScopes),
    obligationIds: correctionObligationIdsForRead(correction.requestedLockScopes),
    reason: correction.reason,
    stage: correction.stage,
    status: correction.status,
    terminalAt: correction.terminalAt?.toISOString() ?? null,
    managerDecision: correction.stage === "REQUESTED" ? "PENDING" : correction.status === "REJECTED" ? "REJECTED" : "APPROVED",
    correctionVersionId: correction.correctionVersionId,
    correctionRequestId: correction.correctionVersion?.requestId ?? null,
    recoveryRemaining: correctionProgress.find(row => row.availability === "RECOVERY_IN" || row.direction === "IN")?.remainingAmount ?? "0",
    correctedPaymentState: correctionProgress.find(row => row.direction === "OUT")?.availability ?? "NOT_CREATED",
    approvalState: correction.correctionVersion?.request.state ?? "NOT_CREATED",
    signingState: correction.correctionVersion?.request.signingLifecycle?.evidenceState ?? "NOT_CREATED",
    baseObligations: correction.baseVersion.obligations.map(obligation => ({ id: obligation.id, recipientKey: obligation.recipientKey, amountDue: obligation.amountDue, paidAmount: obligation.cashAllocations.reduce((total, row) => total + BigInt(row.amount), BigInt(0)).toString() })),
  } : null;
  const projectMembers = fullAccess ? project.members.map(({ userId }) => ({ userId })) : [];
  const financialCloseRequests = fullAccess ? (await prisma.financialCloseRequest.findMany({
    where: { projectId }, orderBy: { createdAt: "desc" }, take: 20,
    include: { requestedBy: { select: { name: true } }, events: { orderBy: { createdAt: "asc" } } },
  })).map(item => {
    let expectedVersion: number | null = null;
    try {
      const requested = item.events.find(event => event.decision === "REQUESTED");
      if (requested) expectedVersion = requestedCloseMetadata(requested.reason).expectedVersion;
    } catch { /* Legacy metadata remains read-only; never infer authority. */ }
    const decision = item.events.filter(event => event.decision !== "REQUESTED").at(-1)?.decision ?? null;
    return { id: item.id, action: item.action, reason: item.reason, requestedByName: item.requestedBy.name, createdAt: item.createdAt.toISOString(), decision, expectedVersion,
      canDecide: !decision && expectedVersion === (workspace?.version ?? 0) && actor.id === savedData?.config.managerId };
  }) : [];
  const workBase = `/projects/${encodeURIComponent(projectId)}/costflow`;
  const personalWork = derivePersonalWork({
    projectId, actor: { id: actor.id, role: activeActor.role }, fullAccess, ownerId: project.ownerId,
    closed: savedData?.closed ?? false, readerIds, users,
    config: savedData?.config ?? emptyFinance().config,
    requests: visible.map(request => {
      const revision = request.kind === "IC" && request.creatorId === actor.id && request.state === "DRAFT"
        ? savedData?.revisions.find(value => value.requestId === request.id) : undefined;
      const draft = revision ? savedData?.quotationDrafts?.find(value => value.createdBy === actor.id && value.icRevisionId === revision.id) : undefined;
      const editHref = revision ? draft && (draft.workspaceMode ?? "paired") === "paired"
        ? `${workBase}/paired?draftId=${encodeURIComponent(draft.id)}`
        : revision.quotationId ? `${workBase}/quotations/${encodeURIComponent(revision.quotationId)}/ic`
          : `${workBase}/paired?revisionId=${encodeURIComponent(revision.id)}` : undefined;
      return { id: request.id, projectId: request.projectId, kind: request.kind, title: request.title, state: request.state,
        creatorId: request.creatorId, cashAssigneeId: request.cashAssigneeId, currentStep: request.currentStep, steps: request.steps,
        signingEvidenceState: request.signingLifecycle?.evidenceState, editHref };
    }),
    pendingCashRequestIds: pendingNormalizedCashRequestIds(projectId, normalizedPaymentRequests, cash),
    canManageSettlementCash,
    settlementCashPending: settlementObligationProgress.some(row => row.projectId === projectId && /^\d+$/.test(row.remainingAmount) && BigInt(row.remainingAmount) > BigInt(0)),
    ac: actualCosts ? { state: actualCosts.sheet.state, totalLines: actualCosts.sheet.totalLines, canDecide: actualCosts.sheet.canDecide,
      canReview: actualCosts.controlCenter.capabilities.account, ddConfigured: actualCosts.ddConfigured, requestId: actualCosts.sheet.requestId } : null,
    closeDecisions: financialCloseRequests,
    liquidation: fullAccess ? { canManage: canManageCustomerAccounting, hasSigned: !!customerAccounting.currentLiquidation } : undefined,
  });
  const creator = users.find(person => person.id === actor.id);
  const activeIds = new Set(users.map(person => person.id));
  const icSubmissionSetup = fullAccess ? { managerReady: !!creator?.managerId && activeIds.has(creator.managerId), accountantReady: activeIds.has(savedData?.config.accountantId ?? ""), ceoReady: activeIds.has(savedData?.config.ceoId ?? "") } : undefined;
  return { operationPreviews: fullAccess ? operationConfirmationPreviews(workspace?.version ?? 0, users.find(person => person.id === savedData?.config.managerId)) : undefined, paymentSubmissionPreview: fullAccess ? paymentSubmissionPreview(workspace?.version ?? 0, users.find(person => person.id === users.find(person => person.id === actor.id)?.managerId)) : undefined, icSubmissionSetup, icEntryAction: deriveIcEntryAction({ projectId, data: savedData ?? emptyFinance(), actorId: actor.id, actorRole: activeActor.role, fullAccess, requests: visible, people: users }), project: { id: project.id, name: project.name, ownerId: project.ownerId, members: projectMembers, client: fullAccess ? project.client : null }, clients, suppliers, fullAccess, canManageCustomerAccounting, canManageSettlementCash, settlementObligationProgress, version: workspace?.version ?? 0, data: fullAccess && savedData ? savedData : { ...emptyFinance(), closed: savedData?.closed ?? false }, requests: visible.map(({ signingLifecycle, ...request }) => ({ ...request, cashConfirmationPreview: cashConfirmationPreview({ ...request, steps: request.steps as ApprovalStep[], signingEvidenceState: signingLifecycle?.evidenceState, refund: (request.payload as RequestPayload).refund }, actor.id), decisionPreviews: isProjectSettlementRequest(request.kind, request.payload as RequestPayload) ? settlementDecisionPreviews({ ...request, steps: request.steps as ApprovalStep[] }, actor.id, users) : request.kind === "ACTUAL_COST_APPROVAL" ? {} : dossierDecisionPreviews({ ...request, steps: request.steps as ApprovalStep[] }, actor.id, users), signingMode: signingLifecycle?.mode ?? null, signingEvidenceState: signingLifecycle?.evidenceState ?? null })), cash, users, files, evidence, supplements, history, paymentDossiers, paymentLedger, actualCosts, customerAccounting, financialSummary: fullAccess ? financialSummary : undefined, customerAcceptanceSnapshots, exportSources, settlementDossier, settlementCorrection, financialCloseRequests, personalWork };
}

function correctionScopesForRead(value: Prisma.JsonValue) {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function correctionObligationIdsForRead(value: Prisma.JsonValue) {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export async function executeFinance(projectId: string, expectedVersion: number, actor: Actor, form: FormData, upload: ProjectUpload | null) {
  const requestedCommand = requireValue(text(form, "command"), "thao tác");
  assertLegacyExpenseReadOnly(requestedCommand);
  const requestedSourceFileIds = [
    ...new Set(
      [text(form, "sourceFileId"), ...form.getAll("sourceFileIds").map(value => String(value ?? "").trim())].filter(Boolean),
    ),
  ];
  const prefetchedDriveFiles = new Map<string, ProjectUpload>();
  if (requestedSourceFileIds.length > 0) {
    const [actorRow, memberRow] = await Promise.all([
      prisma.user.findFirst({ where: { id: actor.id, isActive: true }, select: { role: true } }),
      prisma.projectMember.findUnique({ where: { projectId_userId: { projectId, userId: actor.id } }, select: { userId: true } }),
    ]);
    if (actorRow && (actorRow.role === "ADMIN" || !!memberRow)) {
      const candidateFiles = await prisma.projectFile.findMany({
        where: { projectId, id: { in: requestedSourceFileIds } },
        select: { id: true, name: true, mimeType: true, size: true, data: true, driveFileId: true },
      });
      for (const candidate of candidateFiles) {
        if (!candidate.data && candidate.driveFileId) {
          prefetchedDriveFiles.set(candidate.id, await loadProjectFileBytesForEvidence(candidate));
        }
      }
    }
  }
  return prisma.$transaction(async tx => {
    const project = await tx.project.findUnique({ where: { id: projectId }, select: { ownerId: true, members: { select: { userId: true } } } });
    if (!project) throw new Error("Không tìm thấy project.");
    const member = project.members.some(m => m.userId === actor.id);
    const currentActor = await tx.user.findFirst({ where: { id: actor.id, isActive: true }, select: { role: true, managerId: true } });
    if (!currentActor) throw new Error("Tài khoản không còn hoạt động.");
    const isAdmin = currentActor.role === "ADMIN";
    const canCreate = (member || isAdmin) && ["ADMIN", "ACCOUNT"].includes(currentActor.role);
    let workspace = await tx.costFlowWorkspace.findUnique({ where: { projectId } });
    if (!workspace) {
      if (!member && !isAdmin) throw new Error("Bạn không có quyền trên project này.");
      workspace = await tx.costFlowWorkspace.create({ data: { projectId, data: json(emptyFinance()) } });
    }

    const data = hydrateLinePricingData(workspace.data as unknown as FinanceData);
    const cash = await tx.costFlowCash.findMany({ where: { projectId } });
    const requests = await tx.workflowRequest.findMany({ where: { projectId, module: "COSTFLOW" } });
    const command = requestedCommand;
    let savedRevisionId: string | undefined;
    let savedQuotationId: string | undefined;
    let savedDraftId: string | undefined;
    let savedCustomerAcceptanceId: string | undefined;
    let savedCustomerAcceptanceVersion: number | undefined;
    let savedCloseRequestId: string | undefined;
    let exactCloseBinding: { dossierVersionId: string; canonicalHash: string; workspaceVersion: number } | undefined;
    let financialCloseState: "OPEN" | "CLOSED" | undefined;
    let savedScopes: string[] | undefined;
    let customerCashFingerprint: string | undefined;
    let customerCashIdempotencyKey: string | undefined;
    let successMessage: string | undefined;
    const request = requests.find(r => r.id === text(form, "requestId"));
    if (request && isProjectSettlementRequest(request.kind, request.payload)) throw new Error("Hồ sơ quyết toán tổng hợp cần được xử lý từ phiên bản quyết toán. Tải lại rồi mở lại hồ sơ.");
    let affectedRequestId = request?.id;
    const payload = request?.payload as RequestPayload | undefined;
    const approvalSubmittedVersion = async () => request?.currentAttemptId
      ? (await tx.workflowApprovalEvent.findFirst({ where: { requestId: request.id, attemptId: request.currentAttemptId, action: "SUBMIT" }, select: { submittedVersion: true }, orderBy: { createdAt: "desc" } }))?.submittedVersion ?? null
      : null;
    if (command === "SUPPLEMENT_IC_EVIDENCE") {
      const existing = data.evidenceSupplements?.find(s => s.operationId === text(form, "operationId"));
      if (existing) {
        const ids = JSON.parse(text(form, "evidenceIds") || "[]");
        if (!canCreate || existing.actorId !== actor.id || existing.requestId !== request?.id || existing.lineId !== text(form, "lineId") || existing.requestVersion !== Number(text(form, "requestVersion")) || existing.reason !== text(form, "reason") || JSON.stringify(existing.evidenceIds) !== JSON.stringify(ids)) throw new Error("Mã thao tác đã dùng với nội dung khác.");
        return { success: "Bổ sung này đã được lưu.", version: workspace.version };
      }
    }
    if (command === "ADD_CUSTOMER_CASH_IN") {
      if (!member && !isAdmin) throw new Error("Bạn không có quyền ghi nhận tiền khách hàng trên Project này.");
      customerCashIdempotencyKey = bounded(text(form, "idempotencyKey"), "mã chống ghi trùng", 200);
      if (!upload) throw new Error("Thiếu chứng từ tiền khách hàng đã thu.");
      customerCashFingerprint = createHash("sha256").update(JSON.stringify({
        milestone: text(form, "milestone"),
        occurredAt: text(form, "occurredAt"),
        amount: text(form, "amount"),
        reference: text(form, "reference"),
        evidenceSha256: createHash("sha256").update(upload.data).digest("hex"),
      })).digest("hex");
      const existing = await tx.customerCashIn.findUnique({ where: { projectId_idempotencyKey: { projectId, idempotencyKey: customerCashIdempotencyKey } }, select: { id: true, commandFingerprint: true } });
      if (existing) {
        if (existing.commandFingerprint !== customerCashFingerprint) throw new Error("Mã chống ghi trùng đã được dùng với nội dung khác.");
        return { success: "Khoản thu này đã được ghi nhận trước đó.", cashId: existing.id, idempotent: true, version: workspace.version };
      }
    }
    if (workspace.version !== expectedVersion) throw new Error("Dữ liệu đã thay đổi. Tải lại trang trước khi thao tác.");
    const steps = request?.steps as ApprovalStep[] | undefined;
    const canReadRequest = !!request && (member || isAdmin || request.creatorId === actor.id || request.cashAssigneeId === actor.id || !!steps?.some(s => s.assigneeId === actor.id));
    if (!member && !isAdmin && (!canReadRequest || !["DECIDE", "CASH", "TRANSFER", "IC_MANAGER_EXPLANATION", "ADD_PAYMENT_LINE_DISCUSSION"].includes(command)) && !FINANCIAL_CLOSE_COMMANDS.has(command)) throw new Error("Bạn chỉ được xử lý hồ sơ được phân công.");
    if (data.closed && command !== "CONFIGURE" && command !== "REQUEST_REOPEN_PROJECT" && command !== "DECIDE_FINANCIAL_CLOSE" && !(command === "CREATE_REQUEST" && text(form, "kind") === "REOPEN") && !(["DECIDE", "TRANSFER"].includes(command) && request?.kind === "REOPEN")) throw new Error("Tài chính đã đóng. Cần yêu cầu Quản lý mở lại.");
    const needCreator = () => { if (!canCreate) throw new Error("Chỉ Account/người lập được phân công mới được lập hoặc sửa hồ sơ tài chính."); };
    const activeUser = async (id: string) => {
      if (!id || !await tx.user.findFirst({ where: { id, isActive: true }, select: { id: true } })) throw new Error("Thiếu người xử lý đang hoạt động.");
      return id;
    };
    const snapshotFile = async (fileId: string, kind: string, requestId?: string) => {
      if (!fileId) return null;
      if (!member && !isAdmin) throw new Error("Người ngoài project cần tải chứng từ mới vào hồ sơ được giao.");
      const file = await tx.projectFile.findFirst({ where: { id: fileId, projectId } });
      if (!file) throw new Error("Chứng từ phải thuộc đúng project.");
      const resolved = prefetchedDriveFiles.get(file.id) ?? await loadProjectFileBytesForEvidence(file);
      const saved = await tx.costFlowEvidence.create({ data: { projectId, requestId, sourceFileId: file.id, kind, name: resolved.name, mimeType: resolved.mimeType, data: resolved.data, sha256: createHash("sha256").update(resolved.data).digest("hex"), createdBy: actor.id } });
      return saved.id;
    };
    const snapshotUpload = async (kind: string) => {
      if (!upload) throw new Error("Thiếu chứng từ tải lên.");
      return tx.costFlowEvidence.create({ data: { projectId, sourceFileId: `UPLOAD:${randomUUID()}`, kind, name: upload.name, mimeType: upload.mimeType, data: upload.data, sha256: createHash("sha256").update(upload.data).digest("hex"), createdBy: actor.id } });
    };
    const ordinarySteps = async (): Promise<ApprovalStep[]> => {
      const chain = validateSteps(ordinaryApprovalSteps({
        directManagerId: currentActor.managerId,
        accountantId: data.config.accountantId,
        ceoId: data.config.ceoId,
      }));
      for (const step of chain) await activeUser(step.assigneeId);
      return chain;
    };
    const createRequest = async (kind: string, body: RequestPayload, chain: ApprovalStep[], state = "SUBMITTED", draft?: { id: string; version: number }) => {
      const parentId = text(form, "parentRequestId");
      const parent = parentId ? requests.find(r => r.id === parentId && r.kind === kind && r.creatorId === actor.id && ["RETURNED", "REJECTED", "WITHDRAWN", "CANCELLED"].includes(r.state)) : undefined;
      if (parentId && !parent) throw new Error("Hồ sơ nguồn không thuộc đúng loại/project/người lập hoặc chưa ở trạng thái được gửi lại.");
      if (parent && kind === "ADVANCE" && await tx.paymentRequestLine.count({ where: { requestId: parent.id } })) throw new Error("Mở bản sửa ĐNTU liên kết để giữ đúng từng khoản và chứng từ nguồn.");
      if (parent) {
        const response = String(body.explanation ?? "").trim();
        if (!response) throw new Error("Cần một phản hồi chung cho các nội dung được yêu cầu sửa trước khi gửi lại.");
        body.resubmission = { sourceRequestId: parent.id, sourceAttemptId: parent.currentAttemptId ?? "", response };
      }
      const attemptId = state === "SUBMITTED" ? randomUUID() : null;
      if (draft) {
        if (kind !== "REIMBURSEMENT" || !parent || await tx.actualCostApplication.count({ where: { requestId: draft.id } }) || await tx.advanceApplication.count({ where: { applicationRequestId: draft.id } }) || await tx.costFlowCash.count({ where: { requestId: draft.id } })) throw new Error("Bản nháp đã có phân bổ hoặc tiền, cần đối soát trước khi thay thế.");
        await tx.paymentLineDiscussion.deleteMany({ where: { requestId: draft.id } });
        await tx.paymentRequestLine.deleteMany({ where: { requestId: draft.id } });
        await tx.paymentRecipientSnapshot.deleteMany({ where: { requestId: draft.id } });
      }
      const requestData = { projectId, module: "COSTFLOW", kind, title: requireValue(text(form, "title"), "tên hồ sơ"), creatorId: actor.id, cashAssigneeId: actor.id, parentId: parentId || null, steps: json(chain), payload: json(body), state, currentAttemptId: attemptId, currentStep: 0, currentStepArrivedAt: attemptId ? new Date() : null };
      const saved = draft ? await tx.workflowRequest.update({ where: { id: draft.id, version: draft.version, state: "DRAFT", creatorId: actor.id, projectId, parentId }, data: { ...requestData, version: { increment: 1 } } }) : await tx.workflowRequest.create({ data: requestData });
      affectedRequestId = saved.id;
      if (attemptId) await appendDigitalSigningEvent(tx, { requestId: saved.id, version: saved.version, kind: saved.kind, role: "CREATOR", actorId: actor.id, signatureData: form.get("signatureData"), signaturePin: form.get("signaturePin"), commandKey: `SUBMIT:${attemptId}:CREATOR` });
      if (attemptId) await recordApprovalEvent(tx, { requestId: saved.id, module: saved.module, attemptId, submittedVersion: saved.version, mutationVersion: saved.version, stepIndex: 0, role: chain[0]?.role ?? "MANAGER", actorId: actor.id, action: "SUBMIT", recipients: chain[0]?.assigneeId ? [chain[0].assigneeId] : [] });
      return saved;
    };
    const recipient = async (key: string) => {
      if (key.startsWith("USER:")) {
        const id = key.slice(5);
        if (!project.members.some(m => m.userId === id)) throw new Error("Nhân viên nhận tạm ứng phải thuộc project.");
        await activeUser(id);
      } else if (key.startsWith("VENDOR:") || key.startsWith("SUPPLIER:")) {
        const normalized = await resolveSupplierRecipient(tx, projectId, key);
        if (normalized) return normalized.recipientKey;
        if (!key.startsWith("VENDOR:") || !data.beneficiaries.some(b => `VENDOR:${b.id}` === key)) throw new Error("Chưa có thông tin người thụ hưởng NCC.");
      } else throw new Error("Chọn người nhận/NCC.");
      return key;
    };
    const requireEffectiveIc = (id: string) => {
      const revision = data.revisions.find(r => r.id === id && r.effective);
      if (!revision) throw new Error("Cần IC đang có hiệu lực.");
      return revision;
    };
    const resolvePaymentDraft = async () => {
      const parsedLines = JSON.parse(text(form, "lines") || "[]") as Array<{
        stableKey?: unknown;
        description?: unknown;
        amount?: unknown;
        revisionId?: unknown;
        lineId?: unknown;
        recipientKey?: unknown;
        supplierVersionId?: unknown;
        bankVersionId?: unknown;
        evidenceIds?: unknown;
      }>;
      if (!Array.isArray(parsedLines)) throw new Error("Danh sách khoản đề nghị không hợp lệ.");
      const sourceEvidenceIds = [...new Set(parsedLines.flatMap(line => Array.isArray(line.evidenceIds) ? line.evidenceIds.filter((id): id is string => typeof id === "string") : []))];
      const evidenceRows = sourceEvidenceIds.length ? await tx.costFlowEvidence.findMany({
        where: { projectId, id: { in: sourceEvidenceIds } },
        select: { id: true, name: true, kind: true, mimeType: true, sha256: true },
      }) : [];
      if (evidenceRows.length !== sourceEvidenceIds.length) throw new Error("Minh chứng của khoản đề nghị phải thuộc đúng Project.");
      const evidenceById = new Map(evidenceRows.map(row => [row.id, row]));
      const resolvedLines: PaymentDraftLineInput[] = [];
      const normalizedSupplierRecipients = new Map<string, NonNullable<Awaited<ReturnType<typeof resolveSupplierRecipient>>>>();
      for (const rawLine of parsedLines) {
        const revisionId = String(rawLine.revisionId ?? "").trim();
        const lineId = String(rawLine.lineId ?? "").trim();
        const revision = requireEffectiveIc(revisionId);
        const sourceLine = revision.lines.find(line => line.id === lineId);
        if (!sourceLine) throw new Error("Mỗi khoản phải truy được một dòng thuộc IC hiệu lực của Project.");
        const requestedRecipientKey = String(rawLine.recipientKey ?? "").trim();
        const recipientKey = await recipient(requestedRecipientKey);
        let recipientInput: PaymentDraftLineInput["recipient"];
        if (recipientKey.startsWith("USER:")) {
          const userId = recipientKey.slice(5);
          const savedUser = await tx.user.findFirst({ where: { id: userId, isActive: true }, select: { name: true } });
          if (!savedUser) throw new Error("Người nhận nội bộ không còn hoạt động.");
          recipientInput = { projectId, key: recipientKey, type: "EMPLOYEE", name: savedUser.name };
        } else if (recipientKey.startsWith("SUPPLIER:")) {
          const supplier = await resolveSupplierRecipient(tx, projectId, recipientKey);
          if (!supplier) throw new Error("Không tìm thấy phiên bản NCC hoặc tài khoản hiện hành.");
          assertFreshSupplierVersions(supplier, { supplierVersionId: rawLine.supplierVersionId, bankVersionId: rawLine.bankVersionId });
          normalizedSupplierRecipients.set(supplier.recipientKey, supplier);
          recipientInput = { projectId, key: supplier.recipientKey, type: "VENDOR", name: supplier.displayName, bankName: supplier.bankName, accountLast4: supplier.accountLast4, sourceVersion: supplier.frozenSupplierVersion };
        } else {
          const beneficiary = data.beneficiaries.find(item => `VENDOR:${item.id}` === recipientKey);
          if (!beneficiary) throw new Error("Không tìm thấy người thụ hưởng NCC trong Project.");
          const accountDigits = beneficiary.account.replace(/\D/g, "");
          recipientInput = { projectId, key: recipientKey, type: "VENDOR", name: beneficiary.name, bankName: beneficiary.bank, accountLast4: accountDigits ? accountDigits.slice(-4) : undefined, sourceVersion: beneficiary.version };
        }
        resolvedLines.push({
          stableKey: String(rawLine.stableKey ?? ""),
          description: String(rawLine.description ?? ""),
          amount: String(rawLine.amount ?? ""),
          source: { projectId, revisionId, lineId, budgetGross: (sourceLine.cost ?? calculateLineCost(sourceLine)).gross },
          recipient: recipientInput,
          evidenceIds: Array.isArray(rawLine.evidenceIds) ? rawLine.evidenceIds.filter((id): id is string => typeof id === "string") : [],
        });
      }
      const projection = normalizePaymentDraft({ projectId, kind: "ADVANCE", budgetEffectStatus: "EFFECTIVE", milestone: text(form, "milestone"), explanation: text(form, "explanation"), clientTotal: text(form, "clientTotal"), lines: resolvedLines });
      const vendorRecipientKeys = [...new Set(projection.lines.filter(line => line.recipient.type === "VENDOR").map(line => line.recipient.key))];
      const vendorIds = vendorRecipientKeys.filter(key => key.startsWith("VENDOR:")).map(key => key.slice("VENDOR:".length));
      const vendorProofIds = vendorIds.map(id => data.beneficiaries.find(beneficiary => beneficiary.id === id)?.proofId).filter((id): id is string => !!id);
      const vendorProofs = vendorProofIds.length ? await tx.costFlowEvidence.findMany({ where: { projectId, id: { in: vendorProofIds } }, select: { id: true, sha256: true } }) : [];
      const vendorProofById = new Map(vendorProofs.map(proof => [proof.id, proof]));
      const vendorSnapshots = vendorRecipientKeys.map(recipientKey => {
        const normalized = normalizedSupplierRecipients.get(recipientKey);
        if (normalized) return {
          recipientKey: normalized.recipientKey,
          supplierId: normalized.supplierId,
          frozenSupplierVersionId: normalized.frozenSupplierVersionId,
          frozenSupplierVersion: normalized.frozenSupplierVersion,
          bankAccountId: normalized.bankAccountId,
          frozenBankVersionId: normalized.frozenBankVersionId,
          frozenBankVersion: normalized.frozenBankVersion,
          accountFingerprint: normalized.accountFingerprint,
        };
        const id = recipientKey.slice("VENDOR:".length);
        const beneficiary = data.beneficiaries.find(item => item.id === id);
        if (!beneficiary) throw new Error("Mỗi NCC cần thông tin người thụ hưởng hiện hành trước khi gửi.");
        const proof = beneficiary.proofId ? vendorProofById.get(beneficiary.proofId) : undefined;
        if (beneficiary.proofId && !proof) throw new Error("File tham chiếu NCC đã thay đổi hoặc không còn thuộc Project.");
        return {
          recipientKey,
          sourceVersion: beneficiary.version,
          accountFingerprint: createHash("sha256").update(`${beneficiary.name}\u0000${beneficiary.bank}\u0000${beneficiary.account}`).digest("hex"),
          ...(proof ? { proofId: proof.id, proofSha256: proof.sha256 } : {}),
        };
      });
      return { projection, evidenceById, vendorSnapshots };
    };
    const resolveApprovedActuals = async () => {
      let lineRefs: { stableLineId: string; versionId: string; approvalEventId: string; approvalAttemptId: string }[] | undefined;
      const rawRefs = text(form, "acLineRefs");
      if (rawRefs) {
        const parsed = JSON.parse(rawRefs) as unknown;
        if (!Array.isArray(parsed)) throw new Error("Danh sách nguồn AC đã duyệt không hợp lệ.");
        lineRefs = parsed.map(item => {
          if (!item || typeof item !== "object") throw new Error("Nguồn AC đã duyệt không hợp lệ.");
          const value = item as Record<string, unknown>;
          return { stableLineId: String(value.stableLineId ?? ""), versionId: String(value.versionId ?? ""), approvalEventId: String(value.approvalEventId ?? ""), approvalAttemptId: String(value.approvalAttemptId ?? "") };
        });
      }
      return resolveProductionApprovedActualCost({
        projectId,
        versionId: text(form, "acVersionId"),
        approvalEventId: text(form, "acApprovalEventId"),
        approvalAttemptId: text(form, "acApprovalAttemptId"),
        lineIds: lineRefs?.map(ref => ref.stableLineId) ?? form.getAll("acLineIds").map(String).filter(Boolean),
        lineRefs,
      }, tx);
    };
    const applyActualCosts = async (requestId: string, approvedLines: Awaited<ReturnType<typeof resolveApprovedActuals>>) => {
      for (const approved of approvedLines) {
        if (!approved.lineId) throw new Error("Dòng AC đã duyệt thiếu định danh nguồn.");
        const activeUse = await tx.actualCostApplication.findFirst({ where: { versionId: approved.versionId, state: "ACTIVE", request: { state: { notIn: ["WITHDRAWN", "REJECTED", "CANCELLED"] } } }, select: { id: true } });
        if (activeUse) throw new Error("Dòng AC đã được một hồ sơ settlement đang hoạt động sử dụng.");
        await tx.actualCostApplication.create({ data: {
          projectId,
          lineId: approved.lineId,
          versionId: approved.versionId,
          approvalId: approved.approvalEventId,
          requestId,
          recipientKey: approved.recipientKey,
          amount: approved.approvedAmount,
          createdById: actor.id,
        } });
      }
    };
    const resolveSelectedAdvances = async (recipientKey: string): Promise<AdvanceSourceSelection[]> => {
      const raw = text(form, "selectedAdvances");
      if (!raw) return [];
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed) || !parsed.length) throw new Error("Account phải chọn rõ nguồn tạm ứng; hệ thống không áp dụng FIFO.");
      const requested = parsed.map(item => {
        if (!item || typeof item !== "object") throw new Error("Nguồn tạm ứng được chọn không hợp lệ.");
        const value = item as Record<string, unknown>;
        const advanceLineId = String(value.advanceLineId ?? "");
        const selectedAmount = String(value.selectedAmount ?? "");
        if (!advanceLineId || !/^[1-9]\d*$/.test(selectedAmount)) throw new Error("Nguồn và số tiền tạm ứng được chọn phải hợp lệ.");
        return { advanceLineId, selectedAmount };
      });
      if (new Set(requested.map(item => item.advanceLineId)).size !== requested.length) throw new Error("Nguồn tạm ứng bị chọn trùng hoặc đã tái sử dụng.");
      const rows = await tx.paymentRequestLine.findMany({
        where: { projectId, id: { in: requested.map(item => item.advanceLineId) } },
        include: {
          request: { select: { id: true, projectId: true, kind: true, state: true } },
          cashAllocations: { where: { direction: "OUT" }, select: { amount: true } },
          advanceApplications: { where: { state: "ACTIVE" }, select: { amount: true } },
        },
      });
      if (rows.length !== requested.length) throw new Error("Nguồn tạm ứng không thuộc Project hoặc không còn khả dụng.");
      return requested.map(selection => {
        const row = rows.find(candidate => candidate.id === selection.advanceLineId)!;
        if (row.request.projectId !== projectId || row.request.kind !== "ADVANCE" || row.request.state !== "APPROVED") throw new Error("Chỉ được chọn dòng tạm ứng đã duyệt trong cùng Project.");
        if (row.recipientKey !== recipientKey) throw new Error("Không được chọn nguồn tạm ứng chéo người nhận.");
        return {
          projectId,
          recipientKey,
          advanceRequestId: row.request.id,
          advanceLineId: row.id,
          grossOutAmount: row.cashAllocations.reduce((sum, allocation) => sum + BigInt(allocation.amount), BigInt(0)).toString(),
          alreadyAppliedAmount: row.advanceApplications.reduce((sum, application) => sum + BigInt(application.amount), BigInt(0)).toString(),
          selectedAmount: selection.selectedAmount,
        };
      });
    };
    const applySelectedAdvances = async (requestId: string, sources: AdvanceSourceSelection[]) => {
      if (!sources.length) return [];
      const ids: string[] = [];
      const expenseId = `AC_SET:${requestId}`;
      for (const source of sources) {
        const saved = await tx.advanceApplication.create({ data: {
          projectId, applicationRequestId: requestId,
          advanceRequestId: source.advanceRequestId,
          advanceLineId: source.advanceLineId,
          expenseId,
          recipientKey: source.recipientKey,
          amount: source.selectedAmount,
          createdBy: actor.id,
        } });
        ids.push(saved.id);
      }
      return ids;
    };

    switch (command) {
      case "CREATE_PAYMENT_CORRECTION_DRAFT": {
        needCreator();
        if (!request || request.kind !== "ADVANCE" || request.creatorId !== actor.id) throw new Error("Chỉ người lập được tạo bản sửa ĐNTU của mình.");
        affectedRequestId = await paymentCorrectionDraft(tx, projectId, request.id, actor.id, "");
        successMessage = "Đã mở bản sửa ĐNTU liên kết với hồ sơ nguồn.";
        break;
      }
      case "RESUBMIT_RETAINED_PAYMENT": {
        needCreator();
        affectedRequestId = await resubmitRetainedPayment(tx, {
          projectId, actorId: actor.id, sourceId: text(form, "parentRequestId"), sourceVersion: Number(text(form, "sourceVersion")),
          title: text(form, "title"), response: text(form, "explanation"), chain: await ordinarySteps(),
          signatureData: form.get("signatureData"), signaturePin: form.get("signaturePin"),
        });
        successMessage = "Đã trình lại hồ sơ, giữ nguyên nguồn tiền và chứng từ.";
        break;
      }
      case "REQUEST_CLOSE_PROJECT":
      case "REQUEST_REOPEN_PROJECT": {
        const kind = command === "REQUEST_CLOSE_PROJECT" ? "CLOSE" as const : "REOPEN" as const;
        const dossier = await tx.projectSettlementDossier.findUnique({ where: { projectId }, select: { id: true } });
        if (!dossier) throw new Error("Project chưa có hồ sơ quyết toán tổng hợp.");
        const closeRequest = closeProjectRequest({
          projectId,
          dossierId: dossier.id,
          kind,
          reason: text(form, "reason"),
          requester: { id: actor.id, role: currentActor.role, isProjectMember: member, isProjectOwner: project.ownerId === actor.id },
          expectedVersion: expectedVersion + 1,
          financialCloseState: data.closed ? "CLOSED" : "OPEN",
        });
        if (kind === "CLOSE") {
          const closeInput = await currentTwoWayCloseInput(tx, projectId);
          const blockers = twoWayCloseBlockers(closeInput);
          if (blockers.length) throw new Error(blockers.join(" "));
          if (!closeInput.dossier?.canonicalHash) throw new Error("Chưa xác minh được phiên bản quyết toán để đóng tài chính. Mở lại hồ sơ và liên hệ quản trị viên nếu vẫn lỗi.");
          exactCloseBinding = { dossierVersionId: closeInput.dossier.versionId, canonicalHash: closeInput.dossier.canonicalHash, workspaceVersion: expectedVersion + 1 };
        }
        const attemptId = randomUUID();
        const created = await tx.financialCloseRequest.create({ data: { projectId, dossierId: dossier.id, attemptId, action: kind, reason: closeRequest.reason, requestedById: actor.id, ...exactCloseBinding } });
        if (kind === "REOPEN") {
          const baseVersion = await tx.projectSettlementVersion.findFirst({ where: { projectId, dossierId: dossier.id }, orderBy: { version: "desc" }, select: { id: true } });
          if (!baseVersion) throw new Error("Project chưa có phiên bản quyết toán nền để mở lại.");
          const capabilities = form.getAll("correctionCapability").map(String).filter(Boolean) as SettlementCorrectionCapability[];
          await requestSettlementCorrection(tx, {
            projectId,
            dossierId: dossier.id,
            baseVersionId: baseVersion.id,
            requestedById: actor.id,
            reason: closeRequest.reason,
            capabilities: capabilities.length ? capabilities : ["ADD_NEW_AC"],
            obligationIds: form.getAll("correctionObligationId").map(String).filter(Boolean),
          });
        }
        const requestMetadata = JSON.stringify({ requesterRole: closeRequest.requesterRole, expectedVersion: closeRequest.expectedVersion });
        await tx.financialCloseEvent.create({ data: { closeRequestId: created.id, decision: "REQUESTED", reason: requestMetadata, actorId: actor.id, eventHash: createHash("sha256").update(JSON.stringify({ closeRequestId: created.id, decision: "REQUESTED", actorId: actor.id, reason: closeRequest.reason, requestMetadata })).digest("hex") } });
        savedCloseRequestId = created.id;
        break;
      }
      case "DECIDE_FINANCIAL_CLOSE": {
        const closeRequestId = requireValue(text(form, "closeRequestId"), "yêu cầu đóng/mở tài chính");
        const stored = await tx.financialCloseRequest.findFirst({ where: { id: closeRequestId, projectId }, include: { events: { orderBy: { createdAt: "asc" } } } });
        if (!stored) throw new Error("Không tìm thấy yêu cầu đóng/mở trong Project.");
        const requested = stored.events.find(event => event.decision === "REQUESTED");
        if (!requested) throw new Error("Yêu cầu đóng/mở thiếu sự kiện khởi tạo bất biến.");
        const metadata = requestedCloseMetadata(requested.reason);
        const record: FinancialCloseRequestRecord = { projectId, dossierId: stored.dossierId, kind: stored.action as "CLOSE" | "REOPEN", reason: stored.reason, requesterId: stored.requestedById, requesterRole: metadata.requesterRole, expectedVersion: metadata.expectedVersion, events: stored.events.map(event => ({ decision: event.decision as "REQUESTED" | "APPROVE" | "RETURN" | "REJECT", actorId: event.actorId, reason: event.reason, expectedVersion: metadata.expectedVersion, createdAt: event.createdAt.toISOString() })) };
        const decision = text(form, "decision");
        if (decision !== "APPROVE" && decision !== "RETURN" && decision !== "REJECT") throw new Error("Quyết định đóng/mở không hợp lệ.");
        let blockers: string[] = [];
        if (stored.action === "CLOSE") {
          if (!stored.dossierVersionId || !stored.canonicalHash || stored.workspaceVersion === null) throw new Error("Yêu cầu đóng thiếu binding phiên bản/hash bất biến.");
          if (workspace.version !== stored.workspaceVersion) throw new Error("Phiên bản workspace không còn đúng bằng yêu cầu đóng bất biến.");
          const closeInput = await currentTwoWayCloseInput(tx, projectId, stored.dossierVersionId);
          if (!closeInput.dossier || closeInput.dossier.versionId !== stored.dossierVersionId) throw new Error("Phiên bản quyết toán yêu cầu không còn được phê duyệt.");
          if (closeInput.dossier.canonicalHash !== stored.canonicalHash) throw new Error("Canonical hash của phiên bản quyết toán đã thay đổi.");
          blockers = twoWayCloseBlockers(closeInput);
        }
        const next = decideFinancialClose(record, { actorId: actor.id, assignedManagerId: data.config.managerId, decision, reason: text(form, "reason"), currentVersion: expectedVersion, currentCloseState: data.closed ? "CLOSED" : "OPEN", blockers });
        const eventReason = text(form, "reason");
        await tx.financialCloseEvent.create({ data: { closeRequestId: stored.id, decision, reason: eventReason, actorId: actor.id, eventHash: createHash("sha256").update(JSON.stringify({ closeRequestId: stored.id, decision, actorId: actor.id, reason: eventReason, expectedVersion })).digest("hex") } });
        if (stored.action === "REOPEN") {
          const correctionAttempt = await tx.settlementCorrectionAttempt.findFirst({ where: { projectId, terminalAt: null }, orderBy: { createdAt: "desc" } });
          if (!correctionAttempt) throw new Error("Yêu cầu mở lại thiếu vòng sửa có phạm vi phía server.");
          if (decision === "APPROVE") {
            await approveSettlementCorrection(tx, { projectId, attemptId: correctionAttempt.id, actorId: actor.id });
          } else if (decision === "REJECT") {
            await rejectSettlementCorrection(tx, { projectId, attemptId: correctionAttempt.id, actorId: actor.id, status: "REJECTED" });
          }
        }
        if (decision === "APPROVE") data.closed = next.financialCloseState === "CLOSED";
        savedCloseRequestId = stored.id;
        financialCloseState = data.closed ? "CLOSED" : "OPEN";
        break;
      }
      case "CREATE_REOPENED_SETTLEMENT_VERSION": {
        if (data.closed) throw new Error("Tài chính phải được Quản lý duyệt mở lại trước khi ghi nhận nguồn mới.");
        if (actor.id !== project.ownerId || currentActor.role !== "ACCOUNT") throw new Error("Chỉ Account/Project Owner được lập phiên bản quyết toán sau mở lại.");
        const approvedReopen = await tx.financialCloseRequest.findFirst({
          where: { projectId, action: "REOPEN", events: { some: { decision: "APPROVE", actorId: data.config.managerId } } },
          orderBy: { createdAt: "desc" },
          include: { events: { where: { decision: "APPROVE" }, orderBy: { createdAt: "desc" }, take: 1 } },
        });
        if (!approvedReopen) throw new Error("Chưa có quyết định REOPEN được Quản lý phê duyệt.");
        const correctionAttempt = await tx.settlementCorrectionAttempt.findFirst({ where: { projectId, terminalAt: null }, orderBy: { createdAt: "desc" } });
        if (!correctionAttempt || correctionAttempt.stage !== "APPROVED") throw new Error("Vòng sửa chưa được Manager duyệt hoặc không còn hiệu lực.");
        const correctionObligationId = text(form, "correctionObligationId");
        if (correctionObligationId) {
          const corrected = await createSettlementCorrectionVersion(tx, {
            projectId,
            attemptId: correctionAttempt.id,
            actorId: actor.id,
            obligationId: correctionObligationId,
            correctedRecipientKey: text(form, "correctedRecipientKey") || undefined,
            correctedAmount: text(form, "correctedAmount") || undefined,
          });
          affectedRequestId = corrected.requestId;
          break;
        }
        const dossier = await tx.projectSettlementDossier.findUnique({
          where: { projectId },
          include: { versions: { orderBy: { version: "desc" }, include: { request: { select: { state: true } } } } },
        });
        const latestVersion = dossier?.versions[0];
        if (!dossier || !latestVersion || latestVersion.request.state !== "APPROVED") throw new Error("Phiên bản quyết toán nền phải được duyệt bất biến trước khi thêm nguồn mới.");
        const priorLocks = await tx.settlementLock.findMany({
          where: { projectId, dossierVersion: { dossierId: dossier.id } },
          include: { actualCostApplication: { include: { line: { select: { stableLineId: true } }, version: { select: { id: true } }, approval: { select: { id: true } } } } },
        });
        const lockedStableLines = new Set(priorLocks.flatMap(lock => lock.actualCostApplication ? [lock.actualCostApplication.line.stableLineId] : []));
        const lockedVersionIds = new Set(priorLocks.flatMap(lock => lock.actualCostApplication ? [lock.actualCostApplication.version.id] : []));
        const lines = await tx.actualCostLine.findMany({
          where: { projectId },
          include: { versions: { orderBy: { version: "desc" }, take: 1, include: { approvals: true, evidenceLinks: { include: { evidence: true } } } } },
          orderBy: { stableLineId: "asc" },
        });
        const approved = lines.flatMap(line => {
          const version = line.versions[0];
          const approval = version?.approvals[0];
          return version && approval && version.version === line.currentVersion && version.state === "APPROVED" && approval.action === "APPROVED"
            ? [{ line, version, approval }]
            : [];
        });
        const changedLockedSource = approved.find(item => lockedStableLines.has(item.line.stableLineId) && !lockedVersionIds.has(item.version.id));
        if (changedLockedSource) throw new Error("Chưa có thẩm quyền adjustment cho dòng AC đã chi/đã khóa; không được đổi amount, recipient hoặc provenance.");
        const delta = approved.filter(item => !lockedVersionIds.has(item.version.id) && !lockedStableLines.has(item.line.stableLineId));
        const candidates: ReopenedDossierSource[] = delta.map(item => ({ identity: `AC:${item.version.id}`, recipientKey: item.line.recipientKey, amount: item.version.amount, provenance: item.approval.id, approvalState: "DD_APPROVED" }));
        const priorSources = priorLocks.flatMap(lock => lock.actualCostApplication ? [{ identity: `AC:${lock.actualCostApplication.version.id}`, recipientKey: lock.recipientKey, amount: lock.actualCostApplication.amount, provenance: lock.actualCostApplication.approval.id }] : []);
        const plan = planReopenedDossierDelta({
          prior: { stableDossierId: dossier.id, versions: dossier.versions.map(version => ({ id: version.id, sources: version.id === latestVersion.id ? priorSources : [] })) },
          requestedDossierId: dossier.id,
          financialCloseState: "OPEN",
          reopenDecision: { decision: "APPROVE", actorId: approvedReopen.events[0].actorId },
          candidates,
        });
        const stepsForDelta = await ordinarySteps();
        const deltaRequest = await tx.workflowRequest.create({ data: { projectId, module: "COSTFLOW", kind: "SETTLEMENT", title: `Hồ sơ quyết toán bổ sung v${latestVersion.version + 1}`, creatorId: actor.id, cashAssigneeId: actor.id, state: "DRAFT", steps: json(stepsForDelta), payload: json({}) } });
        const applications = [] as Array<{ id: string; recipientKey: string; versionId: string; approvalId: string }>;
        for (const item of delta) {
          const application = await tx.actualCostApplication.create({ data: { projectId, lineId: item.line.id, versionId: item.version.id, approvalId: item.approval.id, requestId: deltaRequest.id, recipientKey: item.line.recipientKey, amount: item.version.amount, createdById: actor.id }, select: { id: true, recipientKey: true, versionId: true, approvalId: true } });
          applications.push(application);
        }
        const sourceManifest = { actualCosts: applications.map(application => ({ projectId, recipientKey: application.recipientKey, applicationId: application.id, versionId: application.versionId, approvalId: application.approvalId })), advanceAllocations: [] };
        const projectionHash = createHash("sha256").update(JSON.stringify({ baselineVersionIds: plan.delta.baselineVersionIds, sourceManifest })).digest("hex");
        const createdVersion = await tx.projectSettlementVersion.create({ data: { projectId, dossierId: dossier.id, requestId: deltaRequest.id, version: latestVersion.version + 1, attemptId: randomUUID(), canonicalHash: projectionHash, createdById: actor.id, supersedesId: latestVersion.id, replacementReason: text(form, "reason") || "Nguồn AC mới sau khi mở lại", replacementActorId: actor.id, replacedAt: new Date() } });
        const totalsByRecipient = new Map<string, bigint>();
        for (const item of delta) totalsByRecipient.set(item.line.recipientKey, (totalsByRecipient.get(item.line.recipientKey) ?? BigInt(0)) + BigInt(item.version.amount));
        for (const [recipientKey, amount] of totalsByRecipient) await tx.settlementRecipientObligation.create({ data: { projectId, dossierVersionId: createdVersion.id, recipientKey, recipientType: recipientKey.startsWith("VENDOR:") ? "VENDOR" : "EMPLOYEE", direction: "ADDITIONAL", approvedAcGross: amount.toString(), disbursedAdvance: "0", amountDue: amount.toString() } });
        const seenEvidence = new Set<string>();
        for (const item of delta) for (const link of item.version.evidenceLinks) {
          const evidenceKey = `${link.evidenceId}:${link.kind}`;
          if (seenEvidence.has(evidenceKey)) continue;
          seenEvidence.add(evidenceKey);
          await tx.settlementEvidence.create({ data: { projectId, dossierVersionId: createdVersion.id, evidenceId: link.evidenceId, kind: link.kind, sha256: link.evidence.sha256, addedById: actor.id } });
        }
        await tx.workflowRequest.update({ where: { id: deltaRequest.id }, data: { payload: json({ settlement: { dossierId: dossier.id, dossierVersionId: createdVersion.id, sourceManifest, projectionHash, submitBlockers: [], baselineVersionIds: plan.delta.baselineVersionIds } }) } });
        await tx.settlementCorrectionAttempt.update({ where: { id: correctionAttempt.id }, data: { correctionVersionId: createdVersion.id, stage: "APPROVAL_PENDING" } });
        affectedRequestId = deltaRequest.id;
        break;
      }
      case "SAVE_CUSTOMER_ACCEPTANCE": {
        needCreator();
        const rawActualRows = JSON.parse(text(form, "actualRows") || "[]") as unknown;
        if (!Array.isArray(rawActualRows) || rawActualRows.some(row => !row || typeof row !== "object" || Array.isArray(row))) throw new Error("Dữ liệu nghiệm thu thực tế không hợp lệ.");
        const actualRows: CustomerAcceptanceActualInput[] = rawActualRows.map(row => {
          const value = row as Record<string, unknown>;
          if (typeof value.rowId !== "string" || typeof value.quantity !== "string" || typeof value.days !== "string") throw new Error("Dữ liệu nghiệm thu thực tế không hợp lệ.");
          return { rowId: value.rowId, quantity: value.quantity, days: value.days };
        });
        const result = await createCustomerAcceptanceSnapshot(tx, {
          projectId,
          quotationId: requireValue(text(form, "quotationId"), "phiên bản báo giá"),
          liquidationId: text(form, "liquidationId") || undefined,
          actorId: actor.id,
          actualRows,
          selectedActualCostVersionIds: form.getAll("selectedActualCostVersionIds").map(String),
        });
        savedCustomerAcceptanceId = result.id;
        savedCustomerAcceptanceVersion = result.version;
        break;
      }
      case "SAVE_CUSTOMER_LIQUIDATION": {
        if (!member && !isAdmin) throw new Error("Bạn không có quyền lưu thanh lý khách hàng trên Project này.");
        const documentNumber = bounded(text(form, "documentNumber"), "số biên bản thanh lý", 120);
        const signedAt = calendarDate(text(form, "signedAt"), "Ngày ký thanh lý");
        const amounts = validateLiquidationAmounts({ netAmount: text(form, "netAmount"), vatAmount: text(form, "vatAmount"), grossAmount: text(form, "grossAmount") });
        const evidence = await snapshotUpload("CUSTOMER_LIQUIDATION");
        const latest = await tx.customerLiquidation.findFirst({ where: { projectId }, orderBy: { version: "desc" }, select: { version: true } });
        await tx.customerLiquidation.create({ data: {
          projectId,
          version: (latest?.version ?? 0) + 1,
          documentNumber,
          signedAt,
          ...amounts,
          evidenceId: evidence.id,
          sourceSnapshot: json({ documentNumber, signedAt: signedAt.toISOString(), ...amounts, evidence: { id: evidence.id, name: evidence.name, sha256: evidence.sha256 } }),
          createdById: actor.id,
        } });
        break;
      }
      case "ADD_CUSTOMER_CASH_IN": {
        if (!member && !isAdmin || !customerCashFingerprint || !customerCashIdempotencyKey) throw new Error("Bạn không có quyền ghi nhận tiền khách hàng trên Project này.");
        const milestone = bounded(text(form, "milestone"), "mốc thu tiền", 120);
        const occurredAt = calendarDate(text(form, "occurredAt"), "Ngày thu tiền");
        const amount = positive(text(form, "amount"));
        if (!/^\d+$/.test(amount)) throw new Error("Số tiền khách hàng đã thu phải là số nguyên VND dương.");
        const reference = bounded(text(form, "reference"), "mã tham chiếu", 160);
        const evidence = await snapshotUpload("CUSTOMER_CASH_IN");
        const liquidation = await tx.customerLiquidation.findFirst({ where: { projectId }, orderBy: { version: "desc" }, select: { id: true } });
        await tx.customerCashIn.create({ data: { projectId, liquidationId: liquidation?.id, milestone, occurredAt, amount, reference, evidenceId: evidence.id, idempotencyKey: customerCashIdempotencyKey, commandFingerprint: customerCashFingerprint, createdById: actor.id } });
        break;
      }
      case "CREATE_PAYMENT_DOSSIER": {
        needCreator();
        const kind = text(form, "kind");
        if (kind !== "ADVANCE") throw new Error("Lát cắt đa khoản hiện chỉ hỗ trợ Đề nghị tạm ứng.");
        const { projection, evidenceById, vendorSnapshots } = await resolvePaymentDraft();
        const scheduleMilestoneId = text(form, "scheduleMilestoneId");
        const scheduleMilestone = scheduleMilestoneId
          ? (data.vendorPaymentMilestones ?? []).find(item => item.id === scheduleMilestoneId)
          : undefined;
        if (scheduleMilestoneId) {
          if (!scheduleMilestone) throw new Error("Đợt lịch thanh toán không còn tồn tại.");
          if (scheduleMilestone.linkedRequestId) throw new Error("Đợt lịch thanh toán đã liên kết một hồ sơ ĐNTU.");
          const scheduleRevision = data.revisions.find(item => item.id === scheduleMilestone.revisionId && item.effective);
          if (!scheduleRevision || scheduleMilestone.paymentMethod !== "ADVANCE") throw new Error("Đợt lịch thanh toán không còn thuộc IC hiệu lực hoặc không phải ĐNTU.");
          const scheduleSupplierId = await resolveSupplierId(tx, projectId, scheduleMilestone.vendorId);
          const expected = new Map((scheduleMilestone.lineAllocations ?? []).map(item => [item.lineId, item.amount]));
          const actual = new Map<string, bigint>();
          for (const line of projection.lines) {
            const normalizedRecipient = parseSupplierRecipientKey(line.recipient.key);
            const matchesSupplier = normalizedRecipient
              ? normalizedRecipient.supplierId === (scheduleSupplierId ?? scheduleMilestone.vendorId)
              : line.recipient.key === `VENDOR:${scheduleMilestone.vendorId}`;
            if (!matchesSupplier || line.source.revisionId !== scheduleRevision.id) throw new Error("Khoản ĐNTU không khớp NCC hoặc IC của lịch thanh toán.");
            actual.set(line.source.lineId, (actual.get(line.source.lineId) ?? BigInt(0)) + BigInt(line.amount));
          }
          if (expected.size !== actual.size || [...expected].some(([lineId, amount]) => actual.get(lineId)?.toString() !== amount)) throw new Error("Phân bổ ĐNTU đã khác lịch thanh toán; quay lại lịch để điều chỉnh trước khi gửi.");
          if (projection.totalAmount !== scheduleMilestone.amount) throw new Error("Tổng ĐNTU đã khác số tiền của đợt lịch thanh toán.");
        }
        const chain = await ordinarySteps();
        const expectedSettlementDate = calendarDate(text(form, "expectedSettlementDate"), "hạn hoàn ứng dự kiến").toISOString().slice(0, 10);
        const attemptId = randomUUID();
        const saved = await tx.workflowRequest.create({
          data: {
            projectId,
            module: "COSTFLOW",
            kind: "ADVANCE",
            title: requireValue(text(form, "title"), "tên hồ sơ"),
            creatorId: actor.id,
            cashAssigneeId: actor.id,
            state: "SUBMITTED",
            steps: json(chain),
            currentAttemptId: attemptId,
            currentStepArrivedAt: new Date(),
            payload: json({
              normalizedPayment: true,
              milestone: projection.milestone,
              explanation: projection.explanation,
              expectedSettlementDate,
              amount: projection.totalAmount,
              recipientTotals: projection.recipientTotals,
              warnings: projection.warnings,
              vendorSnapshots,
            }),
          },
        });
        affectedRequestId = saved.id;
        if (scheduleMilestone) scheduleMilestone.linkedRequestId = saved.id;
        await appendDigitalSigningEvent(tx, { requestId: saved.id, version: saved.version, kind: saved.kind, role: "CREATOR", actorId: actor.id, signatureData: form.get("signatureData"), signaturePin: form.get("signaturePin"), commandKey: `SUBMIT:${attemptId}:CREATOR` });
        await recordApprovalEvent(tx, { requestId: saved.id, module: saved.module, attemptId, submittedVersion: saved.version, mutationVersion: saved.version, stepIndex: 0, role: chain[0]?.role ?? "MANAGER", actorId: actor.id, action: "SUBMIT", recipients: chain[0]?.assigneeId ? [chain[0].assigneeId] : [] });
        for (const [recipientKey, totalAmount] of Object.entries(projection.recipientTotals)) {
          const resolved = projection.lines.find(line => line.recipient.key === recipientKey)!.recipient;
          await tx.paymentRecipientSnapshot.create({ data: { projectId, requestId: saved.id, recipientKey, recipientType: resolved.type, displayName: resolved.name, bankName: resolved.bankName, accountLast4: resolved.accountLast4, sourceVersion: resolved.sourceVersion, totalAmount } });
        }
        for (const line of projection.lines) {
          await tx.paymentRequestLine.create({ data: {
            projectId,
            requestId: saved.id,
            stableKey: line.stableKey,
            position: line.position,
            description: line.description,
            amount: line.amount,
            icRevisionId: line.source.revisionId,
            icLineId: line.source.lineId,
            sourceSnapshot: json({ ...line.source, effective: true }),
            recipientKey: line.recipient.key,
            evidenceManifest: json(line.evidenceIds.map(id => evidenceById.get(id))),
          } });
        }
        break;
      }
      case "RESUBMIT_PAYMENT_DOSSIER": {
        needCreator();
        if (!request || request.creatorId !== actor.id || request.kind !== "ADVANCE" || request.state !== "DRAFT" || !request.parentId) throw new Error("Chỉ người lập được sửa và gửi lại bản nháp ĐNTU liên kết.");
        const parent = await tx.workflowRequest.findFirst({
          where: { id: request.parentId, projectId, module: "COSTFLOW", kind: request.kind },
          include: { paymentLines: { orderBy: { position: "asc" } } },
        });
        if (!parent || !["RETURNED", "REJECTED"].includes(parent.state) || !parent.paymentLines.length) throw new Error("Bản nguồn không còn ở trạng thái cho phép gửi lại.");
        const response = requireValue(text(form, "explanation"), "phản hồi chung cho nội dung được yêu cầu sửa");
        const { projection, evidenceById, vendorSnapshots } = await resolvePaymentDraft();
        const chain = await ordinarySteps();
        const expectedSettlementDate = calendarDate(text(form, "expectedSettlementDate"), "hạn hoàn ứng dự kiến").toISOString().slice(0, 10);
        const attemptId = randomUUID();
        const parentPayload = parent.payload && typeof parent.payload === "object" ? parent.payload as Record<string, unknown> : {};
        const beforeSnapshot: PaymentDossierSnapshot = {
          title: parent.title,
          milestone: typeof parentPayload.milestone === "string" ? parentPayload.milestone : "",
          explanation: typeof parentPayload.explanation === "string" ? parentPayload.explanation : "",
          lines: parent.paymentLines.map(line => ({
            stableKey: line.stableKey,
            position: line.position,
            description: line.description,
            amount: line.amount,
            icRevisionId: line.icRevisionId,
            icLineId: line.icLineId,
            recipientKey: line.recipientKey,
            documents: Array.isArray(line.evidenceManifest) ? line.evidenceManifest.filter((document): document is PaymentDocumentSnapshot => !!document && typeof document === "object" && "name" in document && typeof document.name === "string") : [],
          })),
        };
        const nextTitle = requireValue(text(form, "title"), "tên hồ sơ");
        const afterSnapshot: PaymentDossierSnapshot = {
          title: nextTitle,
          milestone: projection.milestone,
          explanation: projection.explanation,
          lines: projection.lines.map(line => ({ stableKey: line.stableKey, position: line.position, description: line.description, amount: line.amount, icRevisionId: line.source.revisionId, icLineId: line.source.lineId, recipientKey: line.recipient.key, documents: line.evidenceIds.map(id => evidenceById.get(id)).filter((document): document is NonNullable<typeof document> => !!document) })),
        };
        const diff = diffPaymentDossiers(beforeSnapshot, afterSnapshot);
        await tx.paymentLineDiscussion.deleteMany({ where: { requestId: request.id } });
        await tx.paymentRequestLine.deleteMany({ where: { requestId: request.id } });
        await tx.paymentRecipientSnapshot.deleteMany({ where: { requestId: request.id } });
        for (const [recipientKey, totalAmount] of Object.entries(projection.recipientTotals)) {
          const resolved = projection.lines.find(line => line.recipient.key === recipientKey)!.recipient;
          await tx.paymentRecipientSnapshot.create({ data: { projectId, requestId: request.id, recipientKey, recipientType: resolved.type, displayName: resolved.name, bankName: resolved.bankName, accountLast4: resolved.accountLast4, sourceVersion: resolved.sourceVersion, totalAmount } });
        }
        for (const line of projection.lines) {
          await tx.paymentRequestLine.create({ data: { projectId, requestId: request.id, stableKey: line.stableKey, position: line.position, description: line.description, amount: line.amount, icRevisionId: line.source.revisionId, icLineId: line.source.lineId, sourceSnapshot: json({ ...line.source, effective: true }), recipientKey: line.recipient.key, evidenceManifest: json(line.evidenceIds.map(id => evidenceById.get(id))) } });
        }
        await appendDigitalSigningEvent(tx, { requestId: request.id, version: request.version + 1, kind: request.kind, role: "CREATOR", actorId: actor.id, signatureData: form.get("signatureData"), signaturePin: form.get("signaturePin"), commandKey: `SUBMIT:${attemptId}:CREATOR` });
        if ((await tx.workflowRequest.updateMany({ where: { id: request.id, version: request.version, state: "DRAFT" }, data: { title: nextTitle, state: "SUBMITTED", steps: json(chain), currentStep: 0, currentAttemptId: attemptId, currentStepArrivedAt: new Date(), payload: json({ normalizedPayment: true, milestone: projection.milestone, explanation: projection.explanation, expectedSettlementDate, amount: projection.totalAmount, recipientTotals: projection.recipientTotals, warnings: projection.warnings, vendorSnapshots, resubmission: { sourceRequestId: parent.id, sourceAttemptId: parent.currentAttemptId ?? "", response }, diff }), version: { increment: 1 } } })).count !== 1) throw new Error("Bản nháp đã thay đổi. Tải lại trước khi gửi.");
        await recordApprovalEvent(tx, { requestId: request.id, module: request.module, attemptId, submittedVersion: request.version + 1, mutationVersion: request.version + 1, stepIndex: 0, role: chain[0]?.role ?? "MANAGER", actorId: actor.id, action: "SUBMIT", details: json({ sourceRequestId: parent.id, diff }), recipients: chain[0]?.assigneeId ? [chain[0].assigneeId] : [] });
        affectedRequestId = request.id;
        break;
      }
      case "CREATE_REUSE_DRAFT": {
        needCreator();
        const draft = await initializeQuotationReuseDraft(tx, projectId, { id: actor.id, role: currentActor.role }, data, form);
        savedDraftId = draft.id;
        savedScopes = ["nháp từ nguồn dùng lại"];
        break;
      }
      case "SUPPLEMENT_IC_EVIDENCE": {
        needCreator();
        if (!request || request.kind !== "IC" || request.creatorId !== actor.id || request.state === "DRAFT" || !payload?.lines?.some(l => l.id === text(form, "lineId"))) throw new Error("Chỉ người lập được bổ sung vào dòng IC đã gửi của mình.");
        const requestVersion = Number(text(form, "requestVersion"));
        if (requestVersion !== request.version) throw new Error("Phiên bản hồ sơ đã thay đổi.");
        const evidenceIds = JSON.parse(text(form, "evidenceIds") || "[]") as string[];
        if (!Array.isArray(evidenceIds) || evidenceIds.some(id => typeof id !== "string") || new Set(evidenceIds).size !== evidenceIds.length) throw new Error("Minh chứng không hợp lệ.");
        const proofs = await tx.costFlowEvidence.findMany({ where: { projectId, id: { in: evidenceIds } }, select: { id: true, sha256: true } });
        if (proofs.length !== evidenceIds.length) throw new Error("Minh chứng phải thuộc project.");
        const reason = text(form, "reason").slice(0,5000);
        if (!proofs.length && !reason) throw new Error("Cần minh chứng hoặc lý do bổ sung.");
        const operationId = requireValue(text(form, "operationId"), "mã thao tác");
        if (!/^[\w-]{1,100}$/.test(operationId)) throw new Error("Mã thao tác không hợp lệ.");
        data.evidenceSupplements = [...(data.evidenceSupplements ?? []), { operationId, requestId: request.id, requestVersion, lineId: text(form,"lineId"), evidenceIds, evidenceHashes: Object.fromEntries(proofs.map(p=>[p.id,p.sha256])), reason, actorId: actor.id, createdAt: new Date().toISOString() }];
        break;
      }
      case "FINALIZE_PAIRED_QUOTATION":
      case "SAVE_PAIRED_DRAFT": {
        needCreator();
        const result = await applyPairedCommand({
          async findClientName(clientId) {
            return (await tx.client.findUnique({ where: { id: clientId }, select: { name: true } }))?.name ?? null;
          },
          async countProjectEvidence(targetProjectId, evidenceIds) {
            return tx.costFlowEvidence.count({ where: { projectId: targetProjectId, id: { in: evidenceIds } } });
          },
          async createIcWorkflowRequest(input) {
            return tx.workflowRequest.create({ data: { projectId: input.projectId, module: "COSTFLOW", kind: "IC", title: input.title, creatorId: input.actorId, cashAssigneeId: input.actorId, state: "DRAFT", steps: [], payload: {} }, select: { id: true } });
          },
          async updateIcWorkflowRequest(requestId, payload, incrementVersion) {
            await tx.workflowRequest.update({ where: { id: requestId }, data: { payload: json(payload), ...(incrementVersion ? { version: { increment: 1 } } : {}) } });
          },
          async resolveSupplierId(targetProjectId, supplierOrLegacyId) {
            return resolveSupplierId(tx, targetProjectId, supplierOrLegacyId);
          },
        }, projectId, actor.id, data, requests, form);
        savedDraftId = result.draftId; savedRevisionId = result.revisionId; savedScopes = result.savedScopes;
        affectedRequestId = result.requestId ?? affectedRequestId;
        savedQuotationId = result.quotationId;
        if (result.exportSeal) await sealExportSourceProjection(tx, result.exportSeal);
        break;
      }
      case "CREATE_PAIRED_FROM_QUOTE_DRAFT": {
        needCreator();
        const draft = createPairedFromQuoteDraft(data, requireValue(text(form, "draftId"), "nháp Báo giá"), actor.id);
        savedDraftId = draft.id;
        savedScopes = ["nháp Báo giá & IC"];
        break;
      }
      case "DELETE_QUOTATION_DRAFT": {
        needCreator();
        deleteOwnedQuotationDraft(data, requireValue(text(form, "draftId"), "bản nháp"), actor.id);
        successMessage = "Đã xóa bản nháp.";
        break;
      }
      case "DISCARD_IC_DRAFT": {
        // Đã xác nhận 2026-11-02: người lập được hủy hồ sơ IC nháp chưa từng gửi duyệt.
        // Không chạm ngân sách hay tiền vì nháp chưa có hiệu lực; lịch sử quyết định vẫn được giữ.
        needCreator();
        if (!request || request.kind !== "IC") throw new Error("Không tìm thấy hồ sơ IC nháp.");
        if (request.creatorId !== actor.id) throw new Error("Chỉ người lập được hủy bản nháp IC này.");
        if (request.state !== "DRAFT") throw new Error("Chỉ hủy được bản nháp IC chưa gửi duyệt. Hồ sơ đã gửi dùng Rút hồ sơ hoặc lập revision.");
        const everSubmitted = await tx.workflowApprovalEvent.findFirst({ where: { requestId: request.id, action: { contains: "SUBMIT" } }, select: { id: true } });
        if (everSubmitted) throw new Error("Bản IC này đã từng gửi duyệt nên không hủy nháp được. Dùng Rút hồ sơ hoặc lập revision.");
        const revision = data.revisions.find(r => r.requestId === request.id);
        if (!revision) throw new Error("Không tìm thấy phiên bản IC của hồ sơ nháp.");
        if (revision?.effective) throw new Error("IC đang hiệu lực không hủy được.");
        const reason = bounded(text(form, "reason"), "lý do hủy bản nháp IC", 5000);
        await tx.workflowRequest.update({ where: { id: request.id }, data: { state: "WITHDRAWN", version: { increment: 1 } } });
        await tx.workflowDecision.create({ data: { requestId: request.id, version: request.version + 1, step: request.currentStep, actorId: actor.id, action: "WITHDRAW", reason: `Hủy nháp chưa gửi: ${reason}` } });
        // Worksheet nháp đang trỏ tới revision này được tách ra để người lập lập IC mới từ cùng nội dung.
        for (const draft of data.quotationDrafts ?? []) if (draft.icRevisionId === revision.id) delete draft.icRevisionId;
        successMessage = `Đã hủy bản nháp IC-R${revision.number}. Có thể lập IC mới.`;
        break;
      }
      case "CONFIGURE": {
        if (!isAdmin) throw new Error("Chỉ Admin được cấu hình phân công.");
        const requestedOperationIds = form.getAll("operationUserIds").map(String);
        const activeProjectMembers = await tx.projectMember.findMany({
          where: { projectId, user: { isActive: true } },
          select: { userId: true },
        });
        const operationUserIds = operationAssignmentIds(requestedOperationIds, activeProjectMembers.map(item => item.userId));
        if (operationUserIds.length !== new Set(requestedOperationIds.filter(Boolean)).size) throw new Error("Operations phải là tài khoản đang hoạt động và được phân công vào Project.");
        data.config = { accountantId: await activeUser(text(form, "accountantId")), ceoId: await activeUser(text(form, "ceoId")), managerId: await activeUser(text(form, "managerId")), operationUserIds };
        break;
      }
      case "ADD_BRIEF": {
        needCreator();
        const title = requireValue(text(form, "title"), "tên Brief");
        const sourceId = await snapshotFile(requireValue(text(form, "sourceFileId"), "file Brief"), "BRIEF");
        data.briefs = [...(data.briefs ?? []), { id: randomUUID(), title, sourceId: sourceId! }];
        break;
      }
      case "ADD_PO":
      case "REVISE_PO":
      case "REPLACE_PO": {
        needCreator();
        const number = requireValue(text(form, "poNumber"), "số PO");
        const current = currentPurchaseOrders(data.pos);
        const predecessor = current.find(po => po.id === text(form, "predecessorId"));
        if (command !== "ADD_PO" && !predecessor) throw new Error("Chọn bản PO hiện tại thuộc project; bản nguồn đã thay đổi cần tải lại.");
        if (command === "REVISE_PO" && predecessor?.number !== number) throw new Error("Phiên bản mới phải giữ cùng số PO.");
        if (command === "REPLACE_PO" && predecessor?.number === number) throw new Error("PO thay thế phải có số khác; cùng số dùng tạo phiên bản.");
        if (command !== "REVISE_PO" && data.pos.some(po => po.number === number)) throw new Error("Số PO đã có trong project; chọn tạo phiên bản PO.");
        if (text(form, "confirmed") !== "yes") throw new Error("Xác nhận số PO và giá trị với tài liệu gốc.");
        const net = text(form, "net"); decimal(net);
        if (compare(decimal(net), decimal("0")) < 0) throw new Error("Giá trị PO không được âm.");
        const sourceId = await snapshotFile(requireValue(text(form, "sourceFileId"), "file PO"), "PO");
        const id = randomUUID();
        data.pos.push({ id, number, net, sourceId: sourceId!, poKey: command === "REVISE_PO" ? predecessor!.poKey ?? predecessor!.id : id, version: command === "REVISE_PO" ? (predecessor!.version ?? 1) + 1 : 1, ...(command === "REVISE_PO" ? { parentPoId: predecessor!.id } : command === "REPLACE_PO" ? { replacesPoId: predecessor!.id } : {}), confirmedBy: actor.id, confirmedAt: new Date().toISOString() });
        break;
      }
      case "SAVE_QUOTATION": {
        needCreator();
        const rows = JSON.parse(text(form, "lines")) as Partial<QuotationLine>[];
        if (!Array.isArray(rows) || !rows.length || rows.length > 500 || rows.some(row => !row || typeof row !== "object")) throw new Error("Báo giá cần từ 1 đến 500 hạng mục hợp lệ.");
        const quotations = data.quotations ?? [];
        const parentId = text(form, "quotationId");
        const parent = quotations.find(q => q.id === parentId);
        if (parentId && !parent) throw new Error("Báo giá nguồn không thuộc project.");
        const title = requireValue(text(form, "title"), "tên báo giá");
        const clientId = text(form, "clientId");
        const client = clientId ? await tx.client.findUnique({ where: { id: clientId }, select: { name: true } }) : null;
        if (clientId && !client) throw new Error("Khách hàng không còn trong danh mục dự án.");
        const customer = requireValue(client?.name ?? text(form, "customer"), "khách hàng");
        const lines = rows.map(row => {
          const input = { quantity: String(row.quantity ?? ""), days: String(row.days ?? "1"), unitPrice: String(row.unitPrice ?? ""), basis: row.basis ?? "NET", vatPercent: String(row.vatPercent ?? "") };
          const parentLineId = (row.id && parent?.lines.some(l => l.id === row.id) ? row.id : row.parentQuotationLineId);
          if (parentLineId && !parent?.lines.some(l => l.id === parentLineId)) throw new Error("Dòng báo giá cha không thuộc bản nguồn đã chọn.");
          return { ...input, id: randomUUID(), description: requireValue(String(row.description ?? "").trim(), "nội dung báo giá"), unit: String(row.unit ?? ""), cost: calculateLineCost(input), ...(parentLineId ? { parentQuotationLineId: parentLineId } : {}) };
        });
        const poIds = [...new Set(form.getAll("poIds").map(String))];
        if (poIds.some(id => !data.pos.some(po => po.id === id))) throw new Error("PO không thuộc project.");
        const briefIds = [...new Set(form.getAll("briefIds").map(String))];
        if (briefIds.some(id => !data.briefs?.some(brief => brief.id === id))) throw new Error("Brief không thuộc project.");
        const sourceIds = [...new Set(form.getAll("sourceFileIds").map(String).filter(Boolean))];
        const retainedIds = [...new Set(form.getAll("evidenceIds").map(String))];
        if (retainedIds.some(id => !parent?.evidenceIds.includes(id))) throw new Error("Nguồn Brief/báo giá không hợp lệ.");
        const evidenceIds = [...retainedIds];
        for (const sourceId of sourceIds) evidenceIds.push((await snapshotFile(sourceId, "QUOTATION_SOURCE"))!);
        const quotation = { linePricingSchemaVersion: 2 as const, id: randomUUID(), number: quotations.length + 1, parentId: parent?.id ?? null, title, customer, notes: text(form, "notes"), lines, poIds, briefIds, evidenceIds, createdBy: actor.id, createdAt: new Date().toISOString() };
        data.quotations = [...quotations, quotation];
        savedQuotationId = quotation.id;
        break;
      }
      case "COPY_IC":
      case "SAVE_IC": {
        needCreator();
        if (text(form, "requestId") && !request) throw new Error("IC nháp không thuộc project.");
        const sourceRevisionId = text(form, "sourceRevisionId");
        const source = sourceRevisionId ? data.revisions.find(r => r.id === sourceRevisionId) : data.revisions.find(r => r.requestId === text(form, "parentRequestId"));
        if ((sourceRevisionId || text(form, "parentRequestId")) && !source) throw new Error("Chỉ được sao chép IC từ cùng project.");
        const copySource = source ?? (command === "COPY_IC" ? data.revisions.find(r => r.effective) : undefined);
        if (command === "COPY_IC") {
          if (!copySource) throw new Error("Chọn IC nguồn trong project.");
          form.set("parentRequestId", copySource.requestId);
          form.set("lines", JSON.stringify(copySource.lines));
          for (const id of copySource.poIds) form.append("poIds", id);
          for (const id of copySource.briefIds ?? []) form.append("briefIds", id);
        }
        const existing = data.revisions.find(r => r.requestId === request?.id);
        const working = workingIcRevision(data, requests);
        const parentRequest = requests.find(q => q.id === copySource?.requestId);
        const handoff = !!copySource && ["RETURNED", "WITHDRAWN", "CANCELLED"].includes(parentRequest?.state ?? "") && parentRequest?.creatorId === actor.id;
        if (working && working.id !== existing?.id && !(handoff && working.id === copySource?.id)) throw new Error("Project đã có revision đang xử lý; tiếp tục bản đó trước.");
        if (request && (!existing || request.state !== "DRAFT" || request.creatorId !== actor.id)) throw new Error("Chỉ sửa được IC nháp của người lập. Bản đã trình cần rút trước.");
        const rows = JSON.parse(text(form, "lines")) as Partial<IcLine>[];
        if (!Array.isArray(rows) || rows.length > 500 || rows.some(row => !row || typeof row !== "object")) throw new Error("Danh sách dòng IC không hợp lệ.");
        const knownIds = new Set([...(existing?.lines ?? []), ...(copySource?.lines ?? [])].map(l => l.id));
        const lines = rows.map(row => {
          const retained = [...(existing?.lines ?? []), ...(copySource?.lines ?? [])].find(l => l.id === row.id);
          const input = { quantity: String(row.quantity ?? ""), days: String(row.days ?? retained?.days ?? ""), unitPrice: String(row.unitPrice ?? ""), basis: row.basis ?? "NET", vatPercent: String(row.vatPercent ?? "") };
          if (row.quotationId || row.quotationLineId) {
            const source = data.quotations?.find(q => q.id === row.quotationId);
            if (!source?.lines.some(line => line.id === row.quotationLineId)) throw new Error("Hạng mục báo giá nguồn không thuộc project/phiên bản đã lưu.");
          }
          const description = String(row.description ?? "").trim();
          const issues = draftLineIssues({ ...input, description });
          return { ...input, itemId: retained?.itemId, parameterBinding: normalizeParameterBinding(row.parameterBinding ?? retained?.parameterBinding), evidenceIds: row.evidenceIds ?? retained?.evidenceIds ?? [], evidenceReason: row.evidenceReason ?? retained?.evidenceReason ?? "", internalNotes: row.internalNotes ?? retained?.internalNotes ?? "", id: row.id && knownIds.has(row.id) ? row.id : randomUUID(), description, unit: String(row.unit ?? ""), cost: issues.length ? null : calculateLineCost(input), ...(retained?.originLines ? { originLines: retained.originLines } : {}), ...(row.vendorId ? { vendorId: requireValue(String(row.vendorId), "NCC") } : {}), ...(row.quotationId ? { quotationId: row.quotationId, quotationLineId: row.quotationLineId } : {}) };
        });
        const lineEvidence = [...new Set(lines.flatMap(l => l.evidenceIds ?? []))];
        if (lineEvidence.some(id => typeof id !== "string") || (lineEvidence.length && await tx.costFlowEvidence.count({ where: { projectId, id: { in: lineEvidence } } }) !== lineEvidence.length)) throw new Error("Minh chứng dòng phải thuộc project.");
        if (new Set(lines.map(l => l.id)).size !== lines.length) throw new Error("ID dòng bị trùng.");
        for (const line of lines) {
          if (!line.vendorId) continue;
          const normalizedVendorId = await resolveSupplierId(tx, projectId, line.vendorId);
          if (normalizedVendorId) {
            line.vendorId = normalizedVendorId;
          } else if (!data.beneficiaries.some(b => b.id === line.vendorId)) {
            throw new Error("NCC không thuộc project.");
          }
        }
        const poIds = form.getAll("poIds").map(String);
        if (poIds.some(id => !data.pos.some(po => po.id === id))) throw new Error("PO không thuộc project.");
        const briefIds = [...new Set(form.getAll("briefIds").map(String))];
        if (briefIds.some(id => !data.briefs?.some(brief => brief.id === id))) throw new Error("Brief không thuộc project.");
        const retainedIds = form.has("evidenceIds") ? [...new Set(form.getAll("evidenceIds").map(String))] : [...(existing?.evidenceIds ?? copySource?.evidenceIds ?? [])];
        if (retainedIds.some(id => !(existing?.evidenceIds ?? copySource?.evidenceIds ?? []).includes(id))) throw new Error("Nguồn tài liệu IC không thuộc phiên bản đã chọn.");
        const evidenceIds = [...new Set([...retainedIds, ...lines.flatMap(line => data.quotations?.find(q => q.id === line.quotationId)?.evidenceIds ?? [])])];
        for (const fileId of [...new Set(form.getAll("sourceFileIds").map(String).filter(Boolean))]) evidenceIds.push((await snapshotFile(fileId, "IC_SOURCE"))!);
        if (existing && request) {
          existing.linePricingSchemaVersion = 2; existing.lines = lines; existing.poIds = poIds; existing.briefIds = briefIds; existing.evidenceIds = evidenceIds;
          savedRevisionId = existing.id;
          await tx.workflowRequest.update({ where: { id: request.id }, data: { title: requireValue(text(form, "title"), "tên IC"), version: { increment: 1 }, payload: json({ revisionId: existing.id, lines, poIds, briefIds, evidenceIds }) } });
        } else {
          const id = randomUUID();
          const saved = await createRequest("IC", { revisionId: id, explanation: text(form, "explanation") }, [], "DRAFT");
          const withdrawalReason = parentRequest ? (await tx.workflowDecision.findFirst({ where: { requestId: parentRequest.id, action: "WITHDRAW" }, orderBy: { createdAt: "desc" }, select: { reason: true } }))?.reason : undefined;
          const cancellationReason = parentRequest?.state === "CANCELLED" ? String((requests.find(candidate => candidate.kind === "CANCEL" && candidate.state === "APPROVED" && (candidate.payload as RequestPayload).targetRequestId === parentRequest.id)?.payload as RequestPayload | undefined)?.explanation ?? "") : undefined;
          const lineageReason = text(form, "explanation") || withdrawalReason || cancellationReason || undefined;
          if (handoff && !lineageReason) throw new Error("Thiếu lý do rút/hủy/trả để liên kết revision mới.");
          const revision = { linePricingSchemaVersion: 2 as const, id, number: data.revisions.length + 1, requestId: saved.id, effective: false, lines, poIds, briefIds, evidenceIds, createdBy: actor.id, ...(copySource ? { parentRevisionId: copySource.id, lineageReason, parameterConfig: copySource.parameterConfig ? structuredClone(copySource.parameterConfig) : undefined } : {}) };
          if (handoff && copySource) {
            if (!copySource.submissions?.length && parentRequest) copySource.submissions = [{ linePricingSchemaVersion: 2, requestId: parentRequest.id, requestVersion: parentRequest.version, submittedAt: null, title: parentRequest.title, parameterConfig: copySource.parameterConfig ? structuredClone(copySource.parameterConfig) : undefined, lines: structuredClone(copySource.lines), poIds: [...copySource.poIds], briefIds: [...(copySource.briefIds ?? [])], evidenceIds: [...(copySource.evidenceIds ?? [])] }];
            copySource.supersededByRevisionId = id;
          }
          data.revisions.push(revision);
          savedRevisionId = revision.id;
          await tx.workflowRequest.update({ where: { id: saved.id }, data: { payload: json({ ...revision }) } });
        }
        data.workingRevisionId = savedRevisionId;
        const pairedId = text(form,"pairedDraftId");
        if (pairedId) {
          const paired = data.quotationDrafts?.find(d=>d.id===pairedId && d.createdBy===actor.id && d.icRevisionId===copySource?.id);
          if (!paired || command!=="COPY_IC") throw new Error("Nháp và IC nguồn không khớp.");
          paired.icRevisionId = savedRevisionId;
          const successor = data.revisions.find(r=>r.id===savedRevisionId)!;
          successor.tree = structuredClone(copySource?.tree ?? []);
        }
        break;
      }
      case "SUBMIT": {
        if (!request || request.state !== "DRAFT" || request.creatorId !== actor.id || request.kind !== "IC") throw new Error("Chỉ người lập được gửi IC nháp.");
        const revision = data.revisions.find(r => r.requestId === request.id);
        if (!revision?.lines.length) throw new Error("IC cần ít nhất một dòng hợp lệ.");
        const explanation = requireValue(text(form, "explanation"), "lý do hoặc tóm tắt thay đổi");
        const baseline = effectiveBaseline(data.revisions);
        const parameterRows = revision.lines.map(line => {
          const row = blankPairedRow(line.itemId ?? line.id);
          row.name = line.description;
          row.buy = { ...row.buy, quantity: line.quantity, days: line.days, unitPrice: line.unitPrice, vatPercent: line.vatPercent, basis: line.basis, unit: line.unit, notes: line.internalNotes ?? "", parameterBinding: line.parameterBinding ? structuredClone(line.parameterBinding) : undefined, vendorId: line.vendorId ?? "", evidenceIds: [...(line.evidenceIds ?? [])], evidenceReason: line.evidenceReason ?? "" };
          return row;
        });
        const parameterIssues = parameterFinalizationIssues(parameterRows, revision.parameterConfig, "buy");
        if (parameterIssues.length) {
          const issue = parameterIssues[0];
          throw new Error(`${issue.rowName || issue.rowId || "Hạng mục IC"}: ${issue.message}`);
        }
        revision.lines = completeIcLines(revision.lines);
        validateIcSubmissionEvidence(revision.lines);
        const ids = [...new Set([...(revision.evidenceIds ?? []), ...revision.lines.flatMap(l => l.evidenceIds ?? [])])];
        const proofs = await tx.costFlowEvidence.findMany({ where: { projectId, id: { in: ids } }, select: { id: true, sha256: true } });
        if (proofs.length !== ids.length) throw new Error("Minh chứng đã thay đổi hoặc không thuộc project.");
        revision.evidenceHashes = Object.fromEntries(proofs.map(p => [p.id, p.sha256]));
        revision.linePricingSchemaVersion = 2;
        revision.submissions = [...(revision.submissions ?? []), { linePricingSchemaVersion: 2, requestId: request.id, requestVersion: request.version + 1, submittedAt: new Date().toISOString(), title: request.title, explanation, baselineRevisionId: baseline?.id ?? null, parameterConfig: revision.parameterConfig ? structuredClone(revision.parameterConfig) : undefined, tree: structuredClone(revision.tree ?? []), evidenceHashes: { ...revision.evidenceHashes }, lines: structuredClone(revision.lines), poIds: [...revision.poIds], briefIds: [...(revision.briefIds ?? [])], evidenceIds: [...(revision.evidenceIds ?? [])] }];
        const chain = await ordinarySteps();
        const attemptId = randomUUID();
        const submittedVersion = request.version + 1;
        if ((await tx.workflowRequest.updateMany({ where: { id: request.id, version: request.version }, data: { state: "SUBMITTED", steps: json(chain), currentStep: 0, currentAttemptId: attemptId, currentStepArrivedAt: new Date(), version: { increment: 1 }, payload: json(revision) } })).count !== 1) throw new Error("Dữ liệu đã thay đổi. Tải lại trang trước khi thao tác.");
        await recordApprovalEvent(tx, { requestId: request.id, module: request.module, attemptId, submittedVersion, mutationVersion: submittedVersion, stepIndex: 0, role: chain[0].role, actorId: actor.id, action: "SUBMIT", reason: explanation, details: json({ explanation, baselineRevisionId: baseline?.id ?? null }), recipients: [chain[0].assigneeId] });
        break;
      }
      case "IC_NOTES": {
        needCreator();
        const revision = data.revisions.find(r => r.requestId === request?.id);
        if (!request || !revision || request.creatorId !== actor.id) throw new Error("Chỉ người lập được cập nhật ghi chú nội bộ IC.");
        revision.internalNotes = text(form, "internalNotes");
        await tx.workflowRequest.update({ where: { id: request.id }, data: { version: { increment: 1 } } });
        break;
      }
      case "SAVE_VENDOR_PAYMENT_SCHEDULE": {
        needCreator();
        const rawMilestones = text(form, "milestones");
        if (!rawMilestones) throw new Error("Dữ liệu lịch thanh toán không được rỗng.");
        const parsed = JSON.parse(rawMilestones) as import("./types").VendorPaymentMilestone[];
        if (!Array.isArray(parsed)) throw new Error("Danh sách đợt thanh toán không hợp lệ.");
        const vendorId = requireValue(text(form, "vendorId"), "NCC");
        const revisionId = requireValue(text(form, "revisionId"), "phiên bản IC");
        const revision = data.revisions.find(item => item.id === revisionId);
        if (!revision) throw new Error("Không tìm thấy IC của lịch thanh toán.");
        const normalized = normalizeVendorPaymentSchedule({ revision, vendorId, milestones: parsed })
          .map(item => ({ ...item, id: item.id && !item.id.startsWith("new-") ? item.id : randomUUID() }));
        data.vendorPaymentMilestones = [
          ...(data.vendorPaymentMilestones ?? []).filter(item => item.vendorId !== vendorId || item.revisionId !== revisionId),
          ...normalized,
        ];
        break;
      }
      case "SPLIT_IC_LINE":
      case "MERGE_IC_LINES": {
        needCreator();
        const revision = data.revisions.find(r => r.requestId === request?.id);
        if (!request || request.creatorId !== actor.id || request.state !== "DRAFT" || !revision || workingIcRevision(data, requests)?.id !== revision.id) throw new Error("Chỉ tách/gộp dòng của IC nháp đang xử lý.");
        const ids = form.getAll("lineIds").map(String);
        if (new Set(ids).size !== ids.length || (command === "SPLIT_IC_LINE" ? ids.length !== 1 : ids.length < 2)) throw new Error("Chọn đúng các dòng tách/gộp.");
        const sourceLines = ids.map(id => revision.lines.find(line => line.id === id));
        if (sourceLines.some(line => !line)) throw new Error("Dòng nguồn không thuộc IC nháp.");
        const rows = JSON.parse(text(form, "lines")) as Partial<IcLine>[];
        if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== "object") || (command === "SPLIT_IC_LINE" ? rows.length < 2 || rows.length > 500 : rows.length !== 1)) throw new Error("Nhập các dòng kết quả tách/gộp.");
        data.lineArchive ??= [];
        for (const line of sourceLines) if (line && !data.lineArchive.some(entry => entry.revisionId === revision.id && entry.line.id === line.id)) data.lineArchive.push({ revisionId: revision.id, line: structuredClone(line) });
        const outputs = rows.map(row => {
          const input = { quantity: String(row.quantity ?? ""), days: String(row.days ?? ""), unitPrice: String(row.unitPrice ?? ""), basis: row.basis ?? "NET", vatPercent: String(row.vatPercent ?? "") };
          const description = requireValue(String(row.description ?? "").trim(), "nội dung dòng kết quả");
          const line: IcLine = { ...input, description, unit: String(row.unit ?? ""), id: randomUUID(), cost: draftLineIssues({ ...input, description }).length ? null : calculateLineCost(input), originLines: ids.map(lineId => ({ revisionId: revision.id, lineId })) };
          validateIcLineOrigins(data, line, revision.id); return line;
        });
        revision.lines = [...revision.lines.filter(line => !ids.includes(line.id)), ...outputs];
        if (revision.lines.length > 500) throw new Error("IC tối đa 500 dòng.");
        await tx.workflowRequest.update({ where: { id: request.id }, data: { payload: json(revision), version: { increment: 1 } } });
        savedRevisionId = revision.id;
        break;
      }
      case "APPLY_QUOTATION_LINES": {
        needCreator();
        const revision = data.revisions.find(r => r.requestId === request?.id);
        if (!request || !revision || request.creatorId !== actor.id || request.state !== "DRAFT" || workingIcRevision(data, requests)?.id !== revision.id) throw new Error("Cập nhật báo giá chỉ vào IC nháp đang xử lý; bản đã gửi phải rút trước.");
        const quotation = data.quotations?.find(q => q.id === text(form, "quotationId"));
        if (!quotation) throw new Error("Báo giá không thuộc project.");
        const selected = form.getAll("quotationLineIds").map(String);
        if (!selected.length || new Set(selected).size !== selected.length) throw new Error("Chọn hạng mục báo giá cần cập nhật.");
        const updateQuantity = form.getAll("updateQuantityIds").map(String);
        const updateUnit = form.getAll("updateUnitIds").map(String);
        if ([...updateQuantity, ...updateUnit].some(id => !selected.includes(id))) throw new Error("Trường cập nhật không thuộc dòng đã chọn.");
        for (const id of selected) {
          const row = quotation.lines.find(l => l.id === id);
          if (!row) throw new Error("Hạng mục không thuộc phiên bản báo giá đã chọn.");
          const ancestors = quotationLineAncestors(data.quotations ?? [], quotation.id, row.id);
          const matches = revision.lines.filter(l => ancestors.some(ref => ref.quotationId === l.quotationId && ref.lineId === l.quotationLineId));
          if (matches.length > 1) throw new Error("Nhiều dòng IC dùng nguồn này; cần chọn ánh xạ rõ trước khi cập nhật.");
          const existing = matches[0];
          if (existing) {
            existing.description = row.description;
            if (updateQuantity.includes(id)) existing.quantity = row.quantity;
            if (updateUnit.includes(id)) existing.unit = row.unit;
            existing.quotationId = quotation.id; existing.quotationLineId = row.id;
            existing.cost = draftLineIssues(existing).length ? null : calculateLineCost(existing);
          } else revision.lines.push({ id: randomUUID(), description: row.description, quantity: row.quantity, days: "", unit: row.unit, basis: "NET", unitPrice: "", vatPercent: "", cost: null, quotationId: quotation.id, quotationLineId: row.id });
        }
        if (revision.lines.length > 500) throw new Error("IC tối đa 500 dòng.");
        await tx.workflowRequest.update({ where: { id: request.id }, data: { payload: json(revision), version: { increment: 1 } } });
        savedRevisionId = revision.id;
        break;
      }
      case "PAYMENT":
      case "ADVANCE_SETTLEMENT": {
        await resolveApprovedActuals();
        break;
      }
      case "CREATE_REQUEST": {
        const kind = text(form, "kind");
        if (["CLOSE", "REOPEN"].includes(kind)) throw new Error("Đóng/mở tài chính phải dùng yêu cầu bất biến REQUEST_CLOSE_PROJECT/REQUEST_REOPEN_PROJECT.");
        needCreator();
        if (kind === "CANCEL") {
          requireValue(text(form, "explanation"), "lý do");
          const target = kind === "CANCEL" ? requests.find(r => r.id === text(form, "targetRequestId")) : null;
          const targetRevision = target ? data.revisions.find(revision => revision.requestId === target.id) : undefined;
          const cancellableIc = !!targetRevision?.effective && ["SUBMITTED", "APPROVED", "RETURNED", "REJECTED"].includes(target?.state ?? "");
          if (kind === "CANCEL" && (!target || (!cancellableIc && target.state !== "APPROVED") || cash.some(c => c.requestId === target.id))) throw new Error("Chỉ yêu cầu hủy hồ sơ đã duyệt hoặc IC đang hiệu lực, chưa chi.");
          const managerId = await activeUser(target ? (target.steps as ApprovalStep[])[0]?.assigneeId : data.config.managerId);
          await createRequest(kind, { explanation: text(form, "explanation"), targetRequestId: target?.id }, [{ role: "MANAGER", assigneeId: managerId }]);
          break;
        }
        if (!["ADVANCE", "VENDOR_PAYMENT", "REIMBURSEMENT"].includes(kind)) throw new Error("Loại hồ sơ không hợp lệ.");
        if (kind === "VENDOR_PAYMENT" && text(form, "parentRequestId")) throw new Error("Dùng trình soạn hóa đơn NCC để lập bản thay thế.");
        const replacement = kind === "REIMBURSEMENT" && text(form, "parentRequestId") ? await preparePaymentReplacement(tx, { projectId, actorId: actor.id, sourceId: text(form, "parentRequestId"), sourceVersion: Number(text(form, "sourceVersion")), kind, response: text(form, "explanation") }) : undefined;
        if (replacement) await releasePaymentReplacementSources(tx, replacement, actor.id);
        const approvedActuals = ["VENDOR_PAYMENT", "REIMBURSEMENT"].includes(kind) ? await resolveApprovedActuals() : [];
        const key = await recipient(text(form, "recipientKey"));
        if (kind === "ADVANCE" && !key.startsWith("USER:")) throw new Error("Tạm ứng dành cho nhân viên.");
        if (kind === "VENDOR_PAYMENT" && !key.startsWith("VENDOR:")) throw new Error("Chi NCC cần người thụ hưởng NCC.");
        if (kind === "REIMBURSEMENT" && !key.startsWith("USER:")) throw new Error("Phiếu Hoàn Tạm Ứng dành cho nhân viên; NCC đối soát theo hồ sơ thanh toán.");
        const revision = requireEffectiveIc(text(form, "revisionId"));
        const beneficiary = data.beneficiaries.find(b => `VENDOR:${b.id}` === key);
        const body: RequestPayload = { revisionId: revision.id, recipientKey: key, beneficiaryVersion: beneficiary?.version, explanation: text(form, "explanation"), lines: revision.lines, beneficiary: beneficiary ? { name: beneficiary.name, bank: beneficiary.bank, account: beneficiary.account } : undefined };
        if (replacement) body.replacement = replacement.history;
        let selectedAdvances: AdvanceSourceSelection[] = [];
        if (kind === "REIMBURSEMENT") {
          if (approvedActuals.some(line => line.recipientKey !== key)) throw new Error("AC đã duyệt phải cùng người nhận của hồ sơ hoàn tạm ứng.");
          const settlementRoute = approvedActualSettlementRoute(approvedActuals);
          if (settlementRoute === "VENDOR_PAYMENT") throw new Error("AC chi trực tiếp NCC phải đi qua hồ sơ thanh toán NCC.");
          if (approvedActuals.some(line => line.fundingSource.startsWith("EMPLOYEE_") && !key.startsWith("USER:"))) throw new Error("Nguồn AC nhân sự phải gắn người nhận nhân sự.");
          if (approvedActuals.some(line => line.fundingSource === "VENDOR_ADVANCE" && !key.startsWith("VENDOR:"))) throw new Error("Nguồn AC tạm ứng NCC phải gắn đúng NCC.");
          selectedAdvances = await resolveSelectedAdvances(key);
          const needsAdvance = settlementRoute === "ADVANCE_SETTLEMENT";
          if (needsAdvance && !selectedAdvances.length) throw new Error("Account phải chọn rõ nguồn tạm ứng; hệ thống không áp dụng FIFO.");
          if (!needsAdvance && selectedAdvances.length) throw new Error("AC tự chi không được gắn nguồn tạm ứng.");
          const settlement = selectedAdvances.length
            ? calculateSelectedAdvanceSettlement({ projectId, recipientKey: key, approvedActualLines: approvedActuals, selectedAdvances })
            : { selectedAdvanceLineIds: [], actualUsed: approvedActuals.reduce((total, line) => total + BigInt(line.approvedAmount), BigInt(0)).toString(), advanceApplied: "0", unusedOrRefundDue: "0", overspendOrAdditionalDue: approvedActuals.reduce((total, line) => total + BigInt(line.approvedAmount), BigInt(0)).toString() };
          body.advance = settlement.advanceApplied;
          body.advanceLineIds = settlement.selectedAdvanceLineIds;
          body.selectedAdvanceSources = selectedAdvances.map(source => ({ advanceRequestId: source.advanceRequestId, advanceLineId: source.advanceLineId, selectedAmount: source.selectedAmount }));
          body.actual = settlement.actualUsed;
          body.refund = settlement.unusedOrRefundDue;
          body.additional = settlement.overspendOrAdditionalDue;
          body.amount = body.additional !== "0" ? body.additional : body.refund;
          body.expenseIds = approvedActuals.map(line => line.stableLineId);
        } else if (kind === "VENDOR_PAYMENT") {
          if (approvedActuals.some(line => line.recipientKey !== key)) throw new Error("AC đã duyệt phải cùng NCC của hồ sơ thanh toán.");
          if (approvedActualSettlementRoute(approvedActuals) !== "VENDOR_PAYMENT") throw new Error("Hồ sơ thanh toán NCC chỉ nhận AC nguồn VENDOR_PAYMENT.");
          body.amount = approvedActuals.reduce((total, line) => total + BigInt(line.approvedAmount), BigInt(0)).toString();
          body.expenseIds = approvedActuals.map(line => line.stableLineId);
        } else body.amount = positive(text(form, "amount"));
        if (kind === "ADVANCE" && requests.some(r => r.kind === "ADVANCE" && (r.payload as RequestPayload).recipientKey === key && !["WITHDRAWN", "REJECTED", "CANCELLED"].includes(r.state))) requireValue(body.explanation ?? "", "giải trình tạm ứng bổ sung");
        if (beneficiary?.proofId) {
          const original = await tx.costFlowEvidence.findFirst({
            where: { id: beneficiary.proofId, projectId },
            select: { id: true, sha256: true },
          });
          if (!original) throw new Error("Thiếu căn cứ người thụ hưởng.");
          body.beneficiaryProofId = original.id;
          body.beneficiaryProofSha256 = original.sha256;
        }
        const referencedEvidenceIds = [...new Set((body.evidenceIds ?? []).filter(Boolean))];
        if (referencedEvidenceIds.length > 0) {
          const existingCount = await tx.costFlowEvidence.count({
            where: { projectId, id: { in: referencedEvidenceIds } },
          });
          if (existingCount !== referencedEvidenceIds.length) throw new Error("Thiếu chứng từ đã lưu.");
        }
        const saved = await createRequest(kind, body, await ordinarySteps(), "SUBMITTED", replacement?.draft);
        if (replacement) successMessage = "Đã trình bản thay thế có liên kết; bản cũ và mã phân bổ được giữ trong lịch sử.";
        if (approvedActuals.length) {
          await applyActualCosts(saved.id, approvedActuals);
          body.advanceApplicationIds = await applySelectedAdvances(saved.id, selectedAdvances);
          await tx.workflowRequest.update({ where: { id: saved.id }, data: { payload: json(body) } });
          const recipientType = key.startsWith("VENDOR:") ? "VENDOR" : "EMPLOYEE";
          const displayName = recipientType === "VENDOR" ? data.beneficiaries.find(item => `VENDOR:${item.id}` === key)?.name ?? "NCC" : (await tx.user.findUnique({ where: { id: key.slice(5) }, select: { name: true } }))?.name ?? "Nhân sự";
          await tx.paymentRecipientSnapshot.create({ data: { projectId, requestId: saved.id, recipientKey: key, recipientType, displayName, totalAmount: body.amount! } });
          const source = await tx.actualCostLine.findUniqueOrThrow({ where: { id: approvedActuals[0].lineId! }, select: { icRevisionId: true, icLineId: true } });
          await tx.paymentRequestLine.create({ data: { projectId, requestId: saved.id, stableKey: `settlement:${saved.id}`, position: 0, description: kind === "REIMBURSEMENT" ? "Đối soát AC đã duyệt" : "Thanh toán AC đã duyệt", amount: body.amount!, icRevisionId: source.icRevisionId ?? revision.id, icLineId: source.icLineId ?? revision.lines[0]?.id ?? "UNBUDGETED", sourceSnapshot: json({ selectedAdvances: body.selectedAdvanceSources ?? [], approvedActualRefs: approvedActuals.map(line => ({ stableLineId: line.stableLineId, versionId: line.versionId, approvalEventId: line.approvalEventId, approvalAttemptId: line.approvalAttemptId })) }), recipientKey: key, evidenceManifest: json([]) } });
        }
        break;
      }
      case "DECIDE": {
        if (!request || !steps) throw new Error("Không tìm thấy hồ sơ.");
        if (request.kind === "SETTLEMENT") throw new Error("Hồ sơ quyết toán phải được duyệt qua quy trình quyết toán chuẩn.");
        if (request.kind === "ACTUAL_COST_APPROVAL") throw new Error("Bảng AC phải được Phó Giám đốc duyệt trực tiếp tại tab Thực chi (AC).");
        const submittedVersion = await approvalSubmittedVersion();
        assertApprovalToken(request, form, submittedVersion);
        const role = steps[request.currentStep]?.role;
        const action = text(form, "decision") as Decision;
        if (action === "WITHDRAW" && await tx.workflowRequest.count({ where: { parentId: request.id, state: { notIn: ["DRAFT", "WITHDRAWN", "CANCELLED"] } } })) throw new Error("Hồ sơ đã có bản trình lại. Xử lý bản sửa mới nhất để giữ đúng phân bổ nguồn.");
        const policy = icDecisionPolicy(request.kind, role, action);
        const corrections = correctionItems(form, action, { optional: policy.correctionsOptional });
        const next = decide({ ...request, steps }, actor.id, action, text(form, "reason"), { reasonOptional: policy.reasonOptional });
        const normalizedPayload = request.payload && typeof request.payload === "object" ? request.payload as Record<string, unknown> : {};
        const vendorChecks: Array<{ recipientSnapshotId: string; recipientKey: string; sourceVersion: number; proofId?: string; proofSha256?: string; supplierVersionId?: string; bankAccountVersionId?: string; verificationId?: string }> = [];
        if (action === "APPROVE" && role === "ACCOUNTANT" && text(form, "reviewConfirmed") !== "yes") throw new Error("Kế toán cần xác nhận đã kiểm tra thông tin, chứng từ và phiên bản trước khi chuyển CEO.");
        if (action === "APPROVE" && role === "ACCOUNTANT" && normalizedPayload.normalizedPayment === true) {
          const submittedVendors = Array.isArray(normalizedPayload.vendorSnapshots) ? normalizedPayload.vendorSnapshots : [];
          const recipientSnapshots = await tx.paymentRecipientSnapshot.findMany({ where: { requestId: request.id, recipientType: "VENDOR" } });
          if (submittedVendors.length !== recipientSnapshots.length) throw new Error("Snapshot NCC của hồ sơ không đầy đủ. Trả toàn bộ hồ sơ để lập lại.");
          const proofIds = submittedVendors.map(snapshot => snapshot && typeof snapshot === "object" && "proofId" in snapshot ? String(snapshot.proofId) : "").filter(Boolean);
          const proofs = await tx.costFlowEvidence.findMany({ where: { projectId, id: { in: proofIds } }, select: { id: true, sha256: true } });
          const proofById = new Map(proofs.map(proof => [proof.id, proof]));
          for (const recipientSnapshot of recipientSnapshots) {
            const submitted = submittedVendors.find(snapshot => snapshot && typeof snapshot === "object" && "recipientKey" in snapshot && String(snapshot.recipientKey) === recipientSnapshot.recipientKey);
            const exactTuple = frozenSupplierTuple(submitted);
            if (exactTuple) {
              const current = await resolveSupplierRecipient(tx, projectId, exactTuple.recipientKey);
              const unchanged = current
                && current.supplierId === exactTuple.supplierId
                && current.frozenSupplierVersionId === exactTuple.frozenSupplierVersionId
                && current.bankAccountId === exactTuple.bankAccountId
                && current.frozenBankVersionId === exactTuple.frozenBankVersionId
                && current.accountFingerprint === exactTuple.accountFingerprint
                && recipientSnapshot.sourceVersion === exactTuple.frozenSupplierVersion;
              if (!unchanged) throw new Error("Có NCC đã đổi phiên bản pháp lý hoặc tài khoản. Trả toàn bộ hồ sơ để lập lại theo phiên bản hiện hành.");
              const verification = await tx.supplierVerification.findFirst({
                where: {
                  supplierId: exactTuple.supplierId,
                  supplierVersionId: exactTuple.frozenSupplierVersionId,
                  bankAccountId: exactTuple.bankAccountId,
                  bankAccountVersionId: exactTuple.frozenBankVersionId,
                },
                orderBy: [{ createdAt: "desc" }, { id: "desc" }],
                select: { id: true, decision: true },
              });
              if (verification?.decision !== "VERIFIED") throw new Error("Xác minh đúng phiên bản NCC và tài khoản trước khi Kế toán duyệt hồ sơ.");
              vendorChecks.push({ recipientSnapshotId: recipientSnapshot.id, recipientKey: recipientSnapshot.recipientKey, sourceVersion: exactTuple.frozenSupplierVersion, supplierVersionId: exactTuple.frozenSupplierVersionId, bankAccountVersionId: exactTuple.frozenBankVersionId, verificationId: verification.id });
              continue;
            }
            const beneficiary = data.beneficiaries.find(item => `VENDOR:${item.id}` === recipientSnapshot.recipientKey);
            const sourceVersion = submitted && typeof submitted === "object" && "sourceVersion" in submitted ? Number(submitted.sourceVersion) : Number.NaN;
            const proofId = submitted && typeof submitted === "object" && "proofId" in submitted ? String(submitted.proofId) : "";
            const proofSha256 = submitted && typeof submitted === "object" && "proofSha256" in submitted ? String(submitted.proofSha256) : "";
            const accountFingerprint = submitted && typeof submitted === "object" && "accountFingerprint" in submitted ? String(submitted.accountFingerprint) : "";
            const currentProof = proofById.get(proofId);
            const currentFingerprint = beneficiary ? createHash("sha256").update(`${beneficiary.name}\u0000${beneficiary.bank}\u0000${beneficiary.account}`).digest("hex") : "";
            const proofMatches = proofId
              ? beneficiary?.proofId === proofId && currentProof?.sha256 === proofSha256
              : !beneficiary?.proofId;
            if (!beneficiary || recipientSnapshot.sourceVersion !== sourceVersion || beneficiary.version !== sourceVersion || currentFingerprint !== accountFingerprint || !proofMatches) throw new Error("Có NCC đã đổi thông tin hoặc căn cứ tham chiếu. Không ghi quyết định; trả toàn bộ hồ sơ để sửa và gửi lại.");
            beneficiary.verifiedVersion = beneficiary.version;
            vendorChecks.push({ recipientSnapshotId: recipientSnapshot.id, recipientKey: recipientSnapshot.recipientKey, sourceVersion, proofId, proofSha256 });
          }
        } else if (action === "APPROVE" && role === "ACCOUNTANT" && payload?.recipientKey?.startsWith("VENDOR:")) {
          const beneficiary = data.beneficiaries.find(b => `VENDOR:${b.id}` === payload.recipientKey);
          if (!beneficiary || beneficiary.version !== payload.beneficiaryVersion) throw new Error("Thông tin người nhận đã đổi. Trả hồ sơ để lập lại và xác minh bản mới.");
          beneficiary.verifiedVersion = beneficiary.version;
        }
        if (["CLOSE", "REOPEN"].includes(request.kind)) throw new Error("Yêu cầu đóng/mở cũ không được đổi trạng thái tài chính; hãy lập yêu cầu bất biến mới.");
        if (action === "APPROVE" && request.kind === "AC_REVISION" && next.state === "APPROVED") {
          throw new Error("Dữ liệu chi phí cũ chỉ để đối chiếu. Hãy ghi nhận lại trong Bảng AC.");
        }
        if (action === "APPROVE" && request.kind === "CANCEL") {
          const target = requests.find(r => r.id === payload?.targetRequestId);
          const revision = target ? data.revisions.find(r => r.requestId === target.id) : undefined;
          const cancellableIc = !!revision?.effective && ["SUBMITTED", "APPROVED", "RETURNED", "REJECTED"].includes(target?.state ?? "");
          if (!target || (!cancellableIc && target.state !== "APPROVED") || cash.some(c => c.requestId === target.id)) throw new Error("Hồ sơ đã thay đổi hoặc đã có giao dịch tiền, không được hủy theo nhánh chưa chi.");
          if (revision && cash.some(c => (requests.find(r => r.id === c.requestId)?.payload as RequestPayload)?.revisionId === revision.id)) throw new Error("Đã chi theo IC này, không được hủy theo nhánh chưa chi.");
          if (await tx.settlementLock.count({ where: { projectId, actualCostApplication: { requestId: target.id } } })) throw new Error("Nguồn đã khóa trong quyết toán; cần dùng luồng điều chỉnh đã được duyệt.");
          if (revision) revision.effective = false;
          await tx.workflowRequest.update({ where: { id: target.id }, data: { state: "CANCELLED", version: { increment: 1 } } });
          await releaseVendorInvoiceApplications(tx, target.id, "CANCELLED");
          await tx.actualCostApplication.updateMany({ where: { requestId: target.id, state: "ACTIVE" }, data: { state: "RELEASED", releasedAt: new Date() } });
          const uses = await paymentAdvanceUses(tx, target);
          if (uses.length) await tx.advanceApplication.updateMany({ where: { id: { in: uses.map(row => row.id) }, state: "ACTIVE" }, data: { state: "RELEASED", releasedAt: new Date(), releasedById: actor.id } });
        }
        if (request.kind === "IC") {
          const revision = data.revisions.find(r => r.requestId === request.id);
          if (!revision) throw new Error("Thiếu revision IC.");
          if (action === "APPROVE" && role === "MANAGER") {
            data.revisions.forEach(r => { r.effective = r.id === revision.id; });
          }
          if (action === "WITHDRAW") revision.effective = false;
          // CEO RETURN/REJECT changes approval only; never revoke budget or cash.
        }
        const nextAssignee = action === "APPROVE" && next.state === "SUBMITTED" ? steps[next.currentStep]?.assigneeId : undefined;
        const ceoRecipients = request.kind === "IC" && role === "CEO" && ["RETURN", "REJECT"].includes(action)
          ? [request.creatorId, steps.find(step => step.role === "MANAGER")?.assigneeId, steps.find(step => step.role === "ACCOUNTANT")?.assigneeId].filter((id): id is string => !!id)
          : [];
        if (action === "APPROVE" && requiresDigitalSignature(request.kind)) {
          const signingRole = role as DigitalSigningRole | undefined;
          if (submittedVersion == null || !signingRole || !["MANAGER", "ACCOUNTANT", "CEO"].includes(signingRole)) throw new Error("Không xác định được vai trò hoặc phiên bản ký số hiện tại.");
          await appendDigitalSigningEvent(tx, {
            requestId: request.id,
            version: submittedVersion,
            kind: request.kind,
            role: signingRole,
            actorId: actor.id,
            signatureData: form.get("signatureData"),
            signaturePin: form.get("signaturePin"),
            commandKey: `DECIDE:${request.currentAttemptId}:${submittedVersion}:${signingRole}:APPROVE`,
          });
        }
        if ((await tx.workflowRequest.updateMany({ where: { id: request.id, version: request.version }, data: { ...next, currentStepArrivedAt: next.state === "SUBMITTED" && action === "APPROVE" ? new Date() : next.state === "SUBMITTED" ? request.currentStepArrivedAt : null, version: { increment: 1 } } })).count !== 1) throw new Error("Dữ liệu đã thay đổi. Tải lại trang trước khi thao tác.");
        if (["RETURNED", "REJECTED", "WITHDRAWN", "CANCELLED"].includes(next.state)) {
          await releaseVendorInvoiceApplications(tx, request.id, next.state as "RETURNED" | "REJECTED" | "WITHDRAWN" | "CANCELLED");
        }
        if (action === "WITHDRAW" && next.state === "WITHDRAWN") {
          if (await tx.settlementLock.count({ where: { projectId, actualCostApplication: { requestId: request.id } } })) throw new Error("Nguồn đã khóa trong quyết toán; cần dùng luồng điều chỉnh đã được duyệt.");
          await tx.actualCostApplication.updateMany({ where: { requestId: request.id, state: "ACTIVE" }, data: { state: "RELEASED", releasedAt: new Date() } });
          const uses = await paymentAdvanceUses(tx, request);
          if (uses.length) await tx.advanceApplication.updateMany({ where: { id: { in: uses.map(row => row.id) }, state: "ACTIVE" }, data: { state: "RELEASED", releasedAt: new Date(), releasedById: actor.id } });
        }
        await tx.workflowDecision.create({ data: { requestId: request.id, version: request.version + 1, step: request.currentStep, actorId: actor.id, action, reason: text(form, "reason") } });
        const decisionDetails = corrections.length || vendorChecks.length ? json({ ...(corrections.length ? { correctionItems: corrections } : {}), ...(vendorChecks.length ? { vendorChecks } : {}) }) : undefined;
        await recordApprovalEvent(tx, { requestId: request.id, module: request.module, attemptId: request.currentAttemptId, submittedVersion, mutationVersion: request.version + 1, stepIndex: request.currentStep, role: role ?? "CREATOR", actorId: actor.id, action, reason: text(form, "reason"), details: decisionDetails, recipients: ceoRecipients.length ? ceoRecipients : nextAssignee ? [nextAssignee] : [] });
        if (action === "APPROVE" && next.state === "APPROVED" && requiresDigitalSignature(request.kind)) {
          const approvedSnapshot = await finalizeDigitalApprovedSnapshot(tx, { requestId: request.id, version: submittedVersion! });
          const family = request.kind === "ADVANCE" ? "DNTU" : request.kind === "VENDOR_PAYMENT" ? "DNTT" : request.kind === "REIMBURSEMENT" ? "DNHTU" : null;
          if (family && approvedSnapshot) {
            const approvedRequest = await tx.workflowRequest.findUniqueOrThrow({
              where: { id: request.id },
              include: { paymentLines: { orderBy: { position: "asc" } }, paymentRecipients: { orderBy: { recipientKey: "asc" } } },
            });
            if (!request.currentAttemptId) throw new Error("Hồ sơ thanh toán đã duyệt thiếu approval attempt identity.");
            await sealExportSourceProjection(tx, {
              projectId,
              family,
              sourceKind: request.kind,
              sourceId: request.id,
              sourceVersion: request.version + 1,
              approvalAttemptId: request.currentAttemptId,
              approvedSnapshotId: approvedSnapshot.id,
              signingState: approvedSnapshot.evidenceState,
              payload: {
                request: { id: request.id, kind: request.kind, title: request.title, approvedVersion: request.version + 1 },
                paymentLines: approvedRequest.paymentLines,
                paymentRecipients: approvedRequest.paymentRecipients,
                approvedProjectionHash: approvedSnapshot.projectionSha256,
              },
              lines: approvedRequest.paymentLines.map(line => ({ id: line.stableKey, rawNet: line.amount, rawVat: "0", rawGross: line.amount, vatPercent: "0" })),
            });
          }
        }
        if (normalizedPayload.normalizedPayment === true && ["RETURN", "REJECT"].includes(action)) {
          affectedRequestId = await paymentCorrectionDraft(tx, projectId, request.id, request.creatorId, text(form, "reason"));
        }
        if (request.kind === "IC" && role === "CEO" && action === "RETURN") {
          const reviewed = data.revisions.find(revision => revision.requestId === request.id);
          if (!reviewed) throw new Error("Thiếu revision IC đã xét.");
          if (reviewed.supersededByRevisionId) throw new Error("Revision sửa lại đã tồn tại. Tải lại trang.");
          const correctionId = randomUUID();
          const correctionRequest = await tx.workflowRequest.create({ data: { projectId, module: "COSTFLOW", kind: "IC", title: `${request.title} · bản sửa`, creatorId: request.creatorId, cashAssigneeId: request.creatorId, parentId: request.id, steps: json([]), payload: json({ revisionId: correctionId, explanation: text(form, "reason") }), state: "DRAFT" } });
          const correction = { ...structuredClone(reviewed), id: correctionId, number: data.revisions.length + 1, requestId: correctionRequest.id, effective: false, createdBy: request.creatorId, parentRevisionId: reviewed.id, lineageReason: text(form, "reason") || "CEO trả để sửa", supersededByRevisionId: undefined, submissions: [] };
          reviewed.supersededByRevisionId = correction.id;
          data.revisions.push(correction);
          data.workingRevisionId = correction.id;
          await tx.workflowRequest.update({ where: { id: correctionRequest.id }, data: { payload: json(correction) } });
          savedRevisionId = correction.id;
        }
        break;
      }
      case "IC_MANAGER_EXPLANATION": {
        if (!request || request.kind !== "IC" || !steps || !["RETURNED", "REJECTED"].includes(request.state)) throw new Error("Chỉ ghi giải trình cho IC sau quyết định CEO trả hoặc từ chối.");
        const managerId = steps.find(step => step.role === "MANAGER")?.assigneeId;
        if (!managerId || actor.id !== managerId) throw new Error("Chỉ Quản lý được phân công của IC này có thể ghi giải trình.");
        const explanation = requireValue(text(form, "explanation"), "giải trình của Quản lý");
        const submittedVersion = await approvalSubmittedVersion();
        if ((await tx.workflowRequest.updateMany({ where: { id: request.id, version: request.version }, data: { version: { increment: 1 } } })).count !== 1) throw new Error("Dữ liệu đã thay đổi. Tải lại trang trước khi thao tác.");
        await recordApprovalEvent(tx, { requestId: request.id, module: request.module, attemptId: request.currentAttemptId, submittedVersion, mutationVersion: request.version + 1, stepIndex: request.currentStep, role: "MANAGER", actorId: actor.id, action: "IC_MANAGER_EXPLANATION", reason: explanation });
        break;
      }
      case "ADD_PAYMENT_LINE_DISCUSSION": {
        if (!request || !canReadRequest) throw new Error("Bạn không có quyền đọc hồ sơ này.");
        const line = await tx.paymentRequestLine.findFirst({ where: { id: text(form, "lineId"), requestId: request.id, projectId } });
        if (!line) throw new Error("Khoản trao đổi không thuộc đúng phiên bản hồ sơ.");
        const body = requireValue(text(form, "body"), "nội dung trao đổi");
        if (body.length > 5000) throw new Error("Nội dung trao đổi tối đa 5.000 ký tự.");
        const mentionIds = JSON.parse(text(form, "mentionIds") || "[]") as unknown;
        if (!Array.isArray(mentionIds) || mentionIds.some(id => typeof id !== "string") || new Set(mentionIds).size !== mentionIds.length) throw new Error("Danh sách người được nhắc không hợp lệ.");
        if (mentionIds.length) {
          const activeMentions = await tx.user.count({ where: { id: { in: mentionIds }, isActive: true, memberships: { some: { projectId } } } });
          if (activeMentions !== mentionIds.length) throw new Error("Chỉ được nhắc thành viên đang hoạt động của Project.");
        }
        await tx.paymentLineDiscussion.create({ data: { projectId, requestId: request.id, lineId: line.id, authorId: actor.id, body } });
        break;
      }
      case "TRANSFER": {
        if (!request || !steps || !(isAdmin || steps[0]?.assigneeId === actor.id)) throw new Error("Chỉ Quản lý của hồ sơ hoặc Admin được chuyển giao.");
        const submittedVersion = await approvalSubmittedVersion();
        assertApprovalToken(request, form, submittedVersion);
        const reason = requireValue(text(form, "reason"), "lý do chuyển giao");
        const assigneeId = await activeUser(text(form, "assigneeId"));
        const targetRole = text(form, "transferRole");
        const fromAssigneeId = targetRole === "CASH" ? request.cashAssigneeId : steps[request.currentStep]?.assigneeId;
        if (targetRole === "CASH") {
          const user = await tx.user.findUnique({ where: { id: assigneeId }, select: { role: true } });
          if (!user || !["ACCOUNT", "ADMIN"].includes(user.role)) throw new Error("Người xác nhận tiền phải là Account/người lập.");
          await tx.workflowRequest.update({ where: { id: request.id }, data: { cashAssigneeId: assigneeId, version: { increment: 1 } } });
        } else {
          if (request.state !== "SUBMITTED") throw new Error("Chỉ chuyển giao bước đang chờ xử lý.");
          const role = steps[request.currentStep]?.role;
          const standardAssigneeId = role === "MANAGER" ? steps[0]?.assigneeId : role === "ACCOUNTANT" ? data.config.accountantId : data.config.ceoId;
          await assertEligibleApprovalReceiver(tx, { userId: assigneeId, role, standardAssigneeId });
          const updated = steps.map((step, i) => i === request.currentStep ? { ...step, assigneeId } : step);
          if (fromAssigneeId) await tx.workflowRequestReader.upsert({ where: { requestId_userId: { requestId: request.id, userId: fromAssigneeId } }, create: { requestId: request.id, userId: fromAssigneeId, reason: "TRANSFERRED_STEP" }, update: {} });
          await tx.workflowRequest.update({ where: { id: request.id }, data: { steps: json(updated), currentStepArrivedAt: new Date(), version: { increment: 1 } } });
        }
        await tx.workflowDecision.create({ data: { requestId: request.id, version: request.version + 1, step: request.currentStep, actorId: actor.id, action: `TRANSFER_${targetRole === "CASH" ? "CASH" : "STEP"}:${assigneeId}`, reason } });
        await recordApprovalEvent(tx, { requestId: request.id, module: request.module, attemptId: request.currentAttemptId, submittedVersion, mutationVersion: request.version + 1, stepIndex: request.currentStep, role: targetRole === "CASH" ? "CASH" : steps[request.currentStep]?.role ?? "MANAGER", actorId: actor.id, action: `TRANSFER_${targetRole === "CASH" ? "CASH" : "STEP"}`, reason, fromAssigneeId, toAssigneeId: assigneeId, recipients: [assigneeId] });
        break;
      }
      case "CASH": throw new Error("Giao dịch tiền phải đi qua paymentCash authority.");
      default: throw new Error("Thao tác không hợp lệ.");
    }
    const updated = await tx.costFlowWorkspace.updateMany({ where: { projectId, version: expectedVersion }, data: { version: { increment: 1 }, data: json(data) } });
    if (updated.count !== 1) throw new Error("Dữ liệu đã thay đổi. Tải lại để tránh ghi trùng.");
    await tx.costFlowHistory.create({ data: { projectId, version: expectedVersion + 1, actorId: actor.id, action: command, snapshot: json(data) } });
    return { success: successMessage ?? (savedCloseRequestId ? financialCloseState ? `Đã lưu quyết định; tài chính hiện ${financialCloseState === "CLOSED" ? "đóng" : "mở"}.` : "Đã gửi yêu cầu đóng/mở tài chính." : savedCustomerAcceptanceId ? `Đã lưu phiên bản nghiệm thu khách hàng v${savedCustomerAcceptanceVersion}.` : savedScopes ? `Đã lưu ${savedScopes.map(scope => scope === "QUOTE" ? "Báo giá" : scope === "IC" ? "IC" : "phần đã chọn").join(" và ")}.` : "Đã lưu hồ sơ và lịch sử."), requestId: affectedRequestId, closeRequestId: savedCloseRequestId, financialCloseState, revisionId: savedRevisionId, quotationId: savedQuotationId, draftId: savedDraftId, savedAt: savedDraftId ? data.quotationDrafts?.find(draft => draft.id === savedDraftId)?.updatedAt : undefined, customerAcceptanceId: savedCustomerAcceptanceId, customerAcceptanceVersion: savedCustomerAcceptanceVersion, savedScopes, version: expectedVersion + 1 };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15000 });
}

