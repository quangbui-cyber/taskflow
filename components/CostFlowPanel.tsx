"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { permittedCostFlowTab, resolveCostFlowTab } from "@/lib/costflow/navigation";
export type { CostFlowTabId } from "@/lib/costflow/navigation";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import ActualCostPanel from "@/components/ActualCostPanel";
import ApprovalRequestsPanel, { type CreateRequestIntent } from "@/components/ApprovalRequestsPanel";
import InternalCostPanel from "@/components/InternalCostPanel";
import QuotationPanel from "@/components/QuotationPanel";
import SettlementPanel from "@/components/SettlementPanel";
import CustomerLiquidationPanel from "@/components/costflow/customer/CustomerLiquidationPanel";
import CustomerAcceptanceExport from "@/components/costflow/customer/CustomerAcceptanceExport";
import FinancialLifecycleBar from "@/components/costflow/navigation/FinancialLifecycleBar";
import CostFlowActionBanner, { type CostFlowIssue } from "@/components/costflow/navigation/CostFlowActionBanner";
import CostFlowSettingsDrawer, {
  CostFlowSettingsForm,
} from "@/components/costflow/navigation/CostFlowSettingsDrawer";
import CostFlowOverview from "@/components/costflow/overview/CostFlowOverview";
import PersonalWorkList from "@/components/costflow/overview/PersonalWorkList";
import FinancialSummaryCards from "@/components/costflow/overview/FinancialSummaryCards";
import { SectionCard } from "@/components/costflow/ui/SectionCard";
import { SegmentedControl } from "@/components/costflow/ui/SegmentedControl";
import { StatusPill } from "@/components/costflow/ui/StatusPill";
import { CostFlowToastProvider } from "@/components/costflow/ui/ToastProvider";
import { Button } from "@/components/ui/Button";
import { Alert, Badge } from "@/components/ui/Presentation";
import { workingIcRevision } from "@/lib/costflow/budgetRevisions";
import { confirmDiscardChanges } from "@/lib/ui/useDirtyGuard";
import type { CustomerAccountingReadModel } from "@/lib/costflow/customerAccounting";
import type { FinancialSummary } from "@/lib/costflow/financialSummary";
import type { CashRow, FinanceData, IcRevision, RequestPayload } from "@/lib/costflow/types";
import type { ApprovalStep } from "@/lib/workflow/approval";
import { WORKFLOW_HUB_HREF } from "@/lib/workflow/routes";
import { FilePlus2, Plus, ReceiptText, SlidersHorizontal } from "lucide-react";

export type Request = {
  cashConfirmationPreview?: import("@/lib/costflow/nextStepProjection").NextStepPreview;
  decisionPreviews?: Partial<Record<import("@/lib/workflow/approval").Decision, import("@/lib/costflow/nextStepProjection").NextStepPreview>>;
  id: string;
  module: string;
  parentId: string | null;
  version: number;
  creatorId: string;
  cashAssigneeId: string;
  kind: string;
  state: string;
  title: string;
  currentStep: number;
  currentAttemptId: string | null;
  currentStepArrivedAt: string | null;
  steps: ApprovalStep[];
  payload: RequestPayload;
  approvalEvents: {
    id?: string;
    action: string;
    attemptId: string | null;
    submittedVersion: number | null;
    stepIndex?: number;
    role?: string;
    actorId?: string;
    reason?: string;
    createdAt?: string | Date;
  }[];
  decisions: { id: string; actorId: string; action: string; reason: string; createdAt: string }[];
  createdAt?: string | Date;
};

export type Finance = {
  operationPreviews?: Record<string, import("@/lib/costflow/nextStepProjection").NextStepPreview>;
  paymentSubmissionPreview?: import("@/lib/costflow/nextStepProjection").NextStepPreview;
  icSubmissionSetup?: { managerReady: boolean; accountantReady: boolean; ceoReady: boolean };
  icEntryAction?: import("@/lib/costflow/icEntryAction").IcEntryAction;
  personalWork?: import("@/lib/costflow/types").PersonalWork;
  project: {
    id: string;
    name: string;
    ownerId?: string;
    client?: { id: string; name: string } | null;
    members: { userId: string }[];
  };
  clients?: { id: string; name: string }[];
  suppliers: import("@/lib/costflow/supplierReadModel").CompanySupplier[];
  fullAccess: boolean;
  canManageCustomerAccounting: boolean;
  version: number;
  data: FinanceData;
  requests: Request[];
  cash: CashRow[];
  users: { id: string; name: string; role: string; managerId: string | null }[];
  files: { id: string; name: string; createdAt?: string }[];
  evidence: { id: string; name: string; requestId: string | null; kind: string; mimeType?: string; sha256?: string }[];
  supplements?: import("@/lib/costflow/types").IcEvidenceSupplement[];
  history: { id: string; actorId: string; action: string; version: number; createdAt: string }[];
  paymentDossiers?: {
    requestId: string;
    kind: string;
    title: string;
    state: string;
    milestone: string;
    totalAmount: string;
    actualSources?: import("@/lib/costflow/paymentTypes").PaymentActualSource[];
    advanceSources?: (import("@/lib/costflow/paymentResubmission").SelectedAdvanceReference & { id: string; state: string })[];
    lines: {
      id: string;
      stableKey: string;
      position: number;
      description: string;
      amount: string;
      icRevisionId: string;
      icLineId: string;
      recipientKey: string;
      sourceSnapshot: unknown;
      evidenceManifest: { id?: string; invoiceId?: string; invoiceFileId?: string; format?: string; kind?: string; name: string; sha256?: string }[];
    }[];
    recipients: {
      recipientKey: string;
      recipientType: string;
      displayName: string;
      bankName?: string | null;
      accountLast4?: string | null;
      sourceVersion?: number | null;
      totalAmount: string;
      direction?: "IN" | "OUT";
      paidAmount?: string;
      progress: import("@/lib/costflow/paymentCash").PaymentProgress;
      paidOutAmount: string;
      remainingAmount: string;
    }[];
    supplierSnapshots: {
      recipientKey: string;
      supplierId: string;
      frozenSupplierVersionId: string;
      frozenSupplierVersion: number;
      bankAccountId: string;
      frozenBankVersionId: string;
      frozenBankVersion: number;
      accountFingerprint: string;
      currentSupplierVersionId: string | null;
      currentSupplierVersion: number | null;
      currentBankVersionId: string | null;
      currentBankVersion: number | null;
      verificationStatus: "UNVERIFIED" | "VERIFIED" | "REJECTED" | "STALE";
      verificationReason: string;
      verificationEvidence?: { id: string; name: string } | null;
    }[];
    discussions: { id: string; lineId: string; authorId: string; body: string; createdAt: string; author: { name: string } }[];
    diff: import("@/lib/costflow/paymentDiff").PaymentDossierDiff | null;
  }[];
  paymentLedger?: import("@/lib/costflow/paymentReadModel").PaymentLedgerRow[];
  actualCosts?: {
    lines: import("@/lib/costflow/actualCostReadModel").ActualCostReadLine[];
    removedLines: { id: string; description: string; createdById: string }[];
    evidenceVault: { id: string; name: string; kind: string; sha256: string }[];
    comparisons: import("@/lib/costflow/actualCostReadModel").ActualCostComparison[];
    summary: ReturnType<typeof import("@/lib/costflow/actualCost").actualCostVariance>;
    canDecide: boolean;
    controlCenter: import("@/lib/costflow/actualCostControlCenter").ActualCostControlCenter;
    sheet?: import("@/lib/costflow/actualCostReadModel").ActualCostSheet;
    ddConfigured?: boolean;
  } | null;
  customerAccounting: CustomerAccountingReadModel;
  financialSummary?: FinancialSummary;
  financialCloseRequests?: { id: string; action: string; reason: string; requestedByName: string; createdAt: string; decision: string | null; expectedVersion: number | null; canDecide: boolean }[];
  customerAcceptanceSnapshots: {
    id: string;
    version: number;
    quotationId: string;
    projection: import("@/lib/costflow/customerAcceptanceProjection").CustomerAcceptanceProjection;
    createdAt: string;
  }[];
  exportSources?: {
    id: string;
    family: string;
    sourceKind: string;
    sourceId: string;
    sourceVersion: number;
    projectionHash: string;
    signingState: string | null;
  }[];
};

const requestAnchor = () => (window.location.hash.startsWith("#request-") ? window.location.hash.slice(1) : "");
const subscribeRequestAnchor = (listener: () => void) => {
  window.addEventListener("hashchange", listener);
  window.addEventListener("popstate", listener);
  return () => {
    window.removeEventListener("hashchange", listener);
    window.removeEventListener("popstate", listener);
  };
};
const serverRequestAnchor = () => "";

export type CostFlowCloseSubTab = "settlement" | "acceptance" | "liquidation";

function resolveCloseSubTab(t: string | null | undefined, sub: string | null | undefined): CostFlowCloseSubTab {
  if ((t === "scope" || t === "close") && (sub === "acceptance" || sub === "liquidation")) {
    return sub;
  }
  return "settlement";
}

type ReadinessItem = { label: string; ok: boolean; detail: string };

// Chỉ phản ánh các chuỗi duyệt đã có trong máy chủ, không thêm điều kiện mới:
// hồ sơ IC/chi (Quản lý trực tiếp người lập → Kế toán → CEO), quyết toán
// (Quản lý trực tiếp của Project Owner → Kế toán → CEO), Bảng AC (DD toàn công ty).
function approvalReadiness(finance: Finance): ReadinessItem[] {
  const people = new Map(finance.users.map(person => [person.id, person]));
  const config = finance.data.config;
  const owner = finance.project.ownerId ? people.get(finance.project.ownerId) : undefined;
  const creatorsWithoutManager = finance.project.members
    .map(member => people.get(member.userId))
    .filter((person): person is Finance["users"][number] => !!person && ["ACCOUNT", "ADMIN"].includes(person.role) && (!person.managerId || !people.has(person.managerId)));
  return [
    {
      label: "Quản lý duyệt hồ sơ IC và hồ sơ chi",
      ok: creatorsWithoutManager.length === 0,
      detail: creatorsWithoutManager.length
        ? `Lấy theo Quản lý trực tiếp của người lập. Chưa có Quản lý trực tiếp: ${creatorsWithoutManager.map(person => person.name).join(", ")}. Hồ sơ do những người này lập chưa gửi duyệt được.`
        : "Lấy theo Quản lý trực tiếp của người lập.",
    },
    { label: "Kế toán", ok: people.has(config.accountantId), detail: people.has(config.accountantId) ? people.get(config.accountantId)!.name : "Chưa phân công. Hồ sơ IC, hồ sơ chi và quyết toán đều cần bước này." },
    { label: "CEO", ok: people.has(config.ceoId), detail: people.has(config.ceoId) ? people.get(config.ceoId)!.name : "Chưa phân công. Hồ sơ IC, hồ sơ chi và quyết toán đều cần bước này." },
    {
      label: "Quản lý duyệt quyết toán",
      ok: !!owner?.managerId && people.has(owner.managerId),
      detail: !owner
        ? "Chưa xác định Project Owner."
        : owner.managerId && people.has(owner.managerId)
          ? `Quản lý trực tiếp của Project Owner (${owner.name}): ${people.get(owner.managerId)?.name ?? "đã có"}.`
          : `Project Owner ${owner.name} chưa có Quản lý trực tiếp, nên chưa tạo được hồ sơ quyết toán.`,
    },
    {
      label: "Người duyệt Bảng AC (DD)",
      ok: finance.actualCosts?.ddConfigured !== false,
      detail: finance.actualCosts?.ddConfigured === false ? "Công ty chưa có DD, Bảng AC chưa gửi duyệt được." : "Đã cấu hình cho toàn công ty.",
    },
  ];
}

function ApprovalReadiness({ finance, isAdmin, onlyProblems = false }: { finance: Finance; isAdmin: boolean; onlyProblems?: boolean }) {
  const items = approvalReadiness(finance);
  const problems = items.filter(item => !item.ok);
  if (onlyProblems && !problems.length) return null;
  return <div className="space-y-3">
    {problems.length > 0 && <Alert tone="warning" title={`Còn ${problems.length} bước duyệt chưa đủ người`}>
      Sửa trước khi lập hồ sơ để không bị chặn ở bước gửi.
      {isAdmin && <span className="mt-2 flex flex-wrap gap-x-4 gap-y-1"><Link className="tf-link" href="/admin?tab=users">Bổ sung Quản lý trực tiếp</Link><Link className="tf-link" href="/workflow?tab=templates">Cấu hình người duyệt AC</Link></span>}
    </Alert>}
    <ul className="space-y-2" aria-label="Kiểm tra chuỗi duyệt">
      {(onlyProblems ? problems : items).map(item => <li key={item.label} className="text-sm"><span className="flex flex-wrap items-center gap-2"><Badge tone={item.ok ? "success" : "warning"}>{item.ok ? "Đủ" : "Thiếu"}</Badge><span className="font-medium">{item.label}</span></span><span className="tf-ui-help mt-1 block">{item.detail}</span></li>)}
    </ul>
  </div>;
}

export default function CostFlowPanel({
  finance,
  user,
  projectHeading,
}: {
  finance: Finance;
  user: { id: string; role: string };
  projectHeading?: ReactNode;
  initialTab?: string;
  initialSubTab?: string;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [createIntent, setCreateIntent] = useState<CreateRequestIntent | null>(null);
  const [settingsDrawerOpen, setSettingsDrawerOpen] = useState(false);
  const anchor = useSyncExternalStore(subscribeRequestAnchor, requestAnchor, serverRequestAnchor);
  const canCreate = finance.fullAccess && ["ADMIN", "ACCOUNT"].includes(user.role);
  const latestQuotation = finance.data.quotations?.at(-1);
  const effective = finance.data.revisions.find(revision => revision.effective);
  const metrics = finance.financialSummary;
  let working: ReturnType<typeof workingIcRevision> = undefined;
  let workingError = "";
  try {
    working = workingIcRevision(finance.data, finance.requests);
  } catch (error) {
    workingError = error instanceof Error ? error.message : "Cần đối soát revision";
  }

  const tabParam = searchParams.get("tab");
  const subParam = searchParams.get("sub");
  // Legacy deep links (?tab=scope&sub=acceptance|liquidation) now live under Tiền & Quyết toán.
  const legacyCloseLink = tabParam === "scope" && (subParam === "acceptance" || subParam === "liquidation");
  const activeTab = permittedCostFlowTab(legacyCloseLink ? "close" : tabParam, { fullAccess: finance.fullAccess, isAdmin: user.role === "ADMIN", requestAnchor: !!anchor });
  const closeSubTab = resolveCloseSubTab(tabParam, subParam);

  const isWideTab = ["ic", "expense", "approvals", "close"].includes(activeTab);

  const projectIssues: CostFlowIssue[] = finance.fullAccess && !finance.data.closed
    ? approvalReadiness(finance).filter(item => !item.ok).map(item => ({
      id: `readiness:${item.label}`, title: item.label, description: item.detail,
      action: user.role === "ADMIN"
        ? { label: "Bổ sung phân công", href: item.label.includes("(DD)") ? "/workflow?tab=templates" : item.label.includes("Quản lý") ? "/admin?tab=users" : `/projects/${finance.project.id}/costflow?tab=settings` }
        : { label: "Xem hồ sơ và liên hệ Admin", href: `/projects/${finance.project.id}/costflow?tab=approvals` },
    })) : [];
  const currentPerson = finance.users.find(person => person.id === user.id);
  if (canCreate && !finance.data.closed && !finance.project.members.some(member => member.userId === user.id)
    && (!currentPerson?.managerId || !finance.users.some(person => person.id === currentPerson.managerId))) {
    projectIssues.push({ id: "own-manager", title: "Bạn chưa có Quản lý trực tiếp đang hoạt động",
      description: "Bạn vẫn lưu nháp được; cần Admin bổ sung Quản lý trực tiếp trước khi gửi IC hoặc hồ sơ chi.",
      action: { label: "Bổ sung Quản lý trực tiếp", href: "/admin?tab=users" } });
  }
  const acProjectScope = finance.actualCosts?.controlCenter.capabilities.account || finance.actualCosts?.controlCenter.capabilities.audit;
  const acSheet = finance.actualCosts?.sheet;
  if (acProjectScope && !finance.data.closed && acSheet?.missingEvidenceLines) projectIssues.push({
    id: "ac-evidence", title: `${acSheet.missingEvidenceLines} dòng AC cần kiểm tra chứng từ`,
    description: "Mở Bảng AC để đối chiếu chứng từ và giải trình theo từng khoản.",
    action: { label: "Kiểm tra Bảng AC", href: `/projects/${finance.project.id}/costflow?tab=expense` },
  });
  if (acProjectScope && !finance.data.closed && acSheet?.overBudgetLines) projectIssues.push({
    id: "ac-budget", title: `${acSheet.overBudgetLines} nhóm AC vượt IC trước VAT`,
    description: "Đối chiếu chi phí và giải trình; cảnh báo không tự thay đổi quyền duyệt hay quyền chi tiền.",
    action: { label: "Đối chiếu AC và IC", href: `/projects/${finance.project.id}/costflow?tab=expense` },
  });

  const setTab = async (next: string) => {
    const resolved = resolveCostFlowTab(next);
    if (!resolved || (resolved !== activeTab && !(await confirmDiscardChanges()))) return false;
    const url = new URL(window.location.href);
    url.searchParams.set("tab", resolved);
    if (resolved !== "close") {
      url.searchParams.delete("sub");
    }
    const clearedRequestAnchor = resolved !== "approvals" && url.hash.startsWith("#request-");
    if (clearedRequestAnchor) url.hash = "";
    window.history.pushState(null, "", `${url.pathname}${url.search}${url.hash}`);
    if (clearedRequestAnchor) window.dispatchEvent(new HashChangeEvent("hashchange"));
    return true;
  };

  const handleCloseSubTab = async (sub: CostFlowCloseSubTab) => {
    if (sub !== closeSubTab && !(await confirmDiscardChanges())) return;
    const url = new URL(window.location.href);
    url.searchParams.set("tab", "close");
    if (sub === "settlement") {
      url.searchParams.delete("sub");
    } else {
      url.searchParams.set("sub", sub);
    }
    window.history.pushState(null, "", `${url.pathname}${url.search}${url.hash}`);
  };

  const openApproval = async (requestId: string) => {
    if (!(await confirmDiscardChanges())) return;
    const url = new URL(window.location.href);
    url.searchParams.set("tab", "approvals");
    url.searchParams.delete("sub");
    url.hash = `request-${requestId}`;
    window.history.pushState(null, "", `${url.pathname}${url.search}${url.hash}`);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  };

  const openAdvance = async (params: {
    kind: "ADVANCE" | "VENDOR_PAYMENT";
    recipientKey: string;
    amount: string;
    title: string;
    scheduleMilestoneId?: string;
  }) => {
    if (!(await confirmDiscardChanges())) return;
    const url = new URL(window.location.href);
    url.searchParams.set("tab", "approvals");
    url.searchParams.delete("sub");
    url.hash = "";
    window.history.pushState(null, "", `${url.pathname}${url.search}`);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    setCreateIntent(params);
  };

  const worksheetHref = (revision?: IcRevision) => {
    if (revision) {
      const draft = (finance.data.quotationDrafts ?? []).find(
        value =>
          value.createdBy === user.id &&
          (value.id === revision.pairedDraftId || value.icRevisionId === revision.id),
      );
      if (draft) {
        const sourceId = draft.sourceQuotationId ?? draft.latestQuotationId ?? revision.quotationId;
        if (draft.workspaceMode === "ic" && sourceId) {
          return `/projects/${finance.project.id}/costflow/quotations/${sourceId}/ic?draftId=${encodeURIComponent(draft.id)}`;
        }
        return `/projects/${finance.project.id}/costflow/paired?draftId=${encodeURIComponent(draft.id)}`;
      }
      return `/projects/${finance.project.id}/costflow/paired?revisionId=${encodeURIComponent(revision.id)}`;
    }
    return `/projects/${finance.project.id}/costflow/paired${latestQuotation ? `?quotationId=${encodeURIComponent(latestQuotation.id)}` : ""}`;
  };

  useEffect(() => {
    if (activeTab === "approvals" && anchor) {
      document.getElementById(anchor)?.scrollIntoView({ block: "start" });
    }
  }, [activeTab, anchor]);

  return (
    <CostFlowToastProvider>
      <div className={`cf-workspace-root${isWideTab ? " is-wide" : ""}`}>
        {/* 2-Layer Unified Shell Card */}
        <section className="cf-shell-card" aria-label="Không gian tài chính CostFlow">
          <div className="cf-shell-header">
            {projectHeading ?? (
              <div className="cf-shell-identity">
                <span className="cf-shell-mark" aria-hidden="true">
                  <ReceiptText size={18} />
                </span>
                <div className="cf-shell-title-wrap">
                  <div className="cf-shell-title-row">
                    <h1 className="cf-shell-title">{finance.project.name}</h1>
                    <StatusPill tone={finance.data.closed ? "neutral" : "brand"} dot>
                      {finance.data.closed ? "Đã đóng tài chính" : "Đang triển khai"}
                    </StatusPill>
                  </div>
                  <p className="cf-shell-subtitle">
                    {finance.project.client?.name && (
                      <>
                        <span>Khách hàng: {finance.project.client.name}</span>
                        <span aria-hidden="true">·</span>
                      </>
                    )}
                    <span>Vòng đời ngân sách, hồ sơ chi & quyết toán</span>
                  </p>
                </div>
              </div>
            )}

            <div className="cf-shell-actions">
              <Link className="tf-button-secondary tf-button-size-sm" href={WORKFLOW_HUB_HREF}>
                Hồ sơ chung
              </Link>

              {user.role === "ADMIN" && finance.fullAccess && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setSettingsDrawerOpen(true)}
                >
                  <SlidersHorizontal size={14} aria-hidden="true" />
                  Phân công
                </Button>
              )}

              {activeTab === "scope" && canCreate && !finance.data.closed && (
                <Link className="tf-button-primary tf-button-size-sm" href={worksheetHref()}>
                  <Plus size={15} aria-hidden="true" />
                  Tạo Báo giá &amp; IC mới
                </Link>
              )}

              {activeTab === "ic" && finance.icEntryAction?.primary && (
                <Link
                  className="tf-button-primary tf-button-size-sm"
                  href={finance.icEntryAction.primary.href}
                >
                  <Plus size={15} aria-hidden="true" />
                  {finance.icEntryAction.primary.label}
                </Link>
              )}

              {activeTab === "approvals" && canCreate && !finance.data.closed && (
                <Button
                  size="sm"
                  onClick={async () => {
                    if (!(await confirmDiscardChanges())) return;
                    setTab("approvals");
                    setCreateIntent({});
                  }}
                >
                  <FilePlus2 size={15} aria-hidden="true" />
                  Lập hồ sơ chi
                </Button>
              )}
            </div>
          </div>

          {finance.fullAccess ? (
            <FinancialLifecycleBar
              finance={finance}
              userId={user.id}
              activeTab={activeTab}
              onSelectTab={setTab}
            />
          ) : (
            <nav className="cf-lifecycle-nav" aria-label="Điều hướng hồ sơ được giao">
              <div className="px-4">
                <span className="cf-lifecycle-tab is-active">Hồ sơ được giao</span>
              </div>
            </nav>
          )}
        </section>

        {canCreate && !finance.data.closed && ["scope", "approvals"].includes(activeTab) && !finance.users.find(person => person.id === user.id)?.managerId && (
          <Alert tone="warning" title="Tài khoản của bạn chưa có Quản lý trực tiếp">
            Bạn vẫn lưu nháp được. Cần bổ sung Quản lý trực tiếp trước khi gửi duyệt.
            {user.role === "ADMIN" && <span className="mt-2 block"><Link className="tf-link" href="/admin?tab=users">Bổ sung Quản lý trực tiếp</Link></span>}
          </Alert>
        )}

        {/* Active Stage Workspace */}
        {finance.fullAccess && activeTab === "overview" && (
          <div className="space-y-4">
            <PersonalWorkList
              work={finance.personalWork}
              empty={!working && !effective && !finance.data.closed ? {
                title: "Chưa có IC đang xử lý hoặc có hiệu lực",
                description: canCreate ? "Lập dự toán đầu tiên để bắt đầu đối chiếu ngân sách và chi phí." : "Cần Account lập IC trước khi dùng ngân sách dự án.",
                action: canCreate ? { label: "Lập Báo giá & IC", href: worksheetHref(), primary: true } : undefined,
              } : {
                title: "Chưa có việc đến lượt bạn",
                description: finance.data.closed ? "Tài chính dự án đã đóng. Bạn vẫn xem được hồ sơ và lịch sử trong phạm vi được phép." : "Các hồ sơ chưa đến lượt bạn được theo dõi riêng; số liệu tài chính vẫn cần đối chiếu.",
                action: { label: "Xem IC", href: `/projects/${finance.project.id}/costflow?tab=ic` },
              }}
            >
              <CostFlowActionBanner issues={projectIssues} />
            </PersonalWorkList>
            <FinancialSummaryCards summary={metrics} />
            <CostFlowOverview
              finance={finance}
              user={user}
              canCreate={canCreate}
              working={working}
              effective={effective}
              worksheetHref={worksheetHref(working ?? effective)}
              onSelectTab={setTab}
              onOpenApproval={openApproval}
              onOpenCreateQuotation={() => router.push(worksheetHref())}
              onOpenSettings={() => setSettingsDrawerOpen(true)}
            />
            <PersonalWorkList work={finance.personalWork} waiting />
          </div>
        )}

        {activeTab === "scope" && (
          <QuotationPanel
            userId={user.id}
            finance={finance}
            canCreate={canCreate && !finance.data.closed}
          />
        )}

        {activeTab === "ic" && (
          <InternalCostPanel
            finance={finance}
            user={user}
            canCreate={canCreate && !finance.data.closed}
            working={working}
            workingError={workingError}
            onOpenApproval={openApproval}
            onOpenAdvance={openAdvance}
          />
        )}

        {activeTab === "expense" && (
          <ActualCostPanel
            finance={finance}
            user={user}
            canCreate={canCreate}
            onSelectTab={setTab}
          />
        )}

        {activeTab === "approvals" && (
          <ApprovalRequestsPanel
            finance={finance}
            user={user}
            canCreate={canCreate}
            createIntent={createIntent}
            onConsumeCreateIntent={() => setCreateIntent(null)}
          />
        )}

        {activeTab === "close" && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <SegmentedControl<CostFlowCloseSubTab>
                label="Phân khu quyết toán và thu chi"
                value={closeSubTab}
                onChange={handleCloseSubTab}
                items={[
                  { id: "settlement", label: "Quyết toán nội bộ & Sổ quỹ" },
                  {
                    id: "acceptance",
                    label: "Nghiệm thu khối lượng",
                    count: finance.customerAcceptanceSnapshots.length,
                  },
                  {
                    id: "liquidation",
                    label: "Thanh lý & Công nợ KH (AR)",
                    badge: finance.customerAccounting.currentLiquidation ? "Đã ký" : undefined,
                  },
                ]}
              />
            </div>

            {closeSubTab === "settlement" && (
              <SettlementPanel finance={finance} user={user} canCreate={canCreate} />
            )}
            {closeSubTab === "acceptance" && (
              <CustomerAcceptanceExport finance={finance} canManage={canCreate} />
            )}
            {closeSubTab === "liquidation" && (
              <CustomerLiquidationPanel
                finance={finance}
                canManage={finance.canManageCustomerAccounting}
              />
            )}
          </div>
        )}

        {activeTab === "settings" && (
          <SectionCard
            title="Phân công tài chính"
            subtitle="Thiết lập người phê duyệt và Operations theo dõi thanh toán cho dự án."
          >
            <section className="mb-6" aria-label="Kiểm tra chuỗi duyệt">
              <h3 className="mb-3 text-sm font-semibold">Kiểm tra chuỗi duyệt</h3>
              <ApprovalReadiness finance={finance} isAdmin={user.role === "ADMIN"} />
            </section>
            <div className="max-w-xl">
              <CostFlowSettingsForm finance={finance} />
            </div>
          </SectionCard>
        )}

        <CostFlowSettingsDrawer
          open={settingsDrawerOpen}
          onClose={() => setSettingsDrawerOpen(false)}
          finance={finance}
        />
      </div>
    </CostFlowToastProvider>
  );
}
