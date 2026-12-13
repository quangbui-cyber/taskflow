"use client";

import Link from "next/link";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import ActualCostPanel from "@/components/ActualCostPanel";
import ApprovalRequestsPanel from "@/components/ApprovalRequestsPanel";
import InternalCostPanel from "@/components/InternalCostPanel";
import QuotationPanel from "@/components/QuotationPanel";
import SettlementPanel from "@/components/SettlementPanel";
import CustomerLiquidationPanel from "@/components/costflow/customer/CustomerLiquidationPanel";
import CustomerAcceptanceExport from "@/components/costflow/customer/CustomerAcceptanceExport";
import FinancialLifecycleBar from "@/components/costflow/navigation/FinancialLifecycleBar";
import CostFlowSettingsDrawer, {
  CostFlowSettingsForm,
} from "@/components/costflow/navigation/CostFlowSettingsDrawer";
import CostFlowOverview from "@/components/costflow/overview/CostFlowOverview";
import { SectionCard } from "@/components/costflow/ui/SectionCard";
import { SegmentedControl } from "@/components/costflow/ui/SegmentedControl";
import { StatusPill } from "@/components/costflow/ui/StatusPill";
import { CostFlowToastProvider } from "@/components/costflow/ui/ToastProvider";
import { Button } from "@/components/ui/Button";
import { workingIcRevision } from "@/lib/costflow/budgetRevisions";
import type { CustomerAccountingReadModel } from "@/lib/costflow/customerAccounting";
import type { CashRow, FinanceData, IcRevision, RequestPayload } from "@/lib/costflow/types";
import type { ApprovalStep } from "@/lib/workflow/approval";
import { WORKFLOW_HUB_HREF } from "@/lib/workflow/routes";
import { FilePlus2, Plus, ReceiptText, SlidersHorizontal } from "lucide-react";

export type Request = {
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
  files: { id: string; name: string }[];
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
  } | null;
  customerAccounting: CustomerAccountingReadModel;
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

export type CostFlowTabId =
  | "overview"
  | "scope"
  | "ic"
  | "approvals"
  | "expense"
  | "requests"
  | "close"
  | "settings";

export type CostFlowCloseSubTab = "settlement" | "acceptance" | "liquidation";

const COSTFLOW_TABS = new Set<CostFlowTabId>([
  "overview",
  "scope",
  "ic",
  "approvals",
  "expense",
  "requests",
  "close",
  "settings",
]);

function resolveTab(t: string | null | undefined, sub?: string | null): CostFlowTabId | null {
  if (!t) return null;
  if (t === "scope" && (sub === "acceptance" || sub === "liquidation")) {
    return "close";
  }
  if (t === "requests") return "approvals";
  return COSTFLOW_TABS.has(t as CostFlowTabId) ? (t as CostFlowTabId) : null;
}

function resolveCloseSubTab(t: string | null | undefined, sub: string | null | undefined): CostFlowCloseSubTab {
  if ((t === "scope" || t === "close") && (sub === "acceptance" || sub === "liquidation")) {
    return sub;
  }
  return "settlement";
}

export default function CostFlowPanel({
  finance,
  user,
  projectHeading,
  initialTab,
  initialSubTab,
}: {
  finance: Finance;
  user: { id: string; role: string };
  projectHeading?: ReactNode;
  initialTab?: string;
  initialSubTab?: string;
}) {
  const [tab, setTabState] = useState<CostFlowTabId | null>(() => resolveTab(initialTab, initialSubTab));
  const [closeSubTab, setCloseSubTab] = useState<CostFlowCloseSubTab>(() =>
    resolveCloseSubTab(initialTab, initialSubTab),
  );
  const [scopeCreateDialogOpen, setScopeCreateDialogOpen] = useState(false);
  const [settingsDrawerOpen, setSettingsDrawerOpen] = useState(false);
  const anchor = useSyncExternalStore(subscribeRequestAnchor, requestAnchor, serverRequestAnchor);
  const canCreate = finance.fullAccess && ["ADMIN", "ACCOUNT"].includes(user.role);
  const latestQuotation = finance.data.quotations?.at(-1);
  const effective = finance.data.revisions.find(revision => revision.effective);
  let working: ReturnType<typeof workingIcRevision> = undefined;
  let workingError = "";
  try {
    working = workingIcRevision(finance.data, finance.requests);
  } catch (error) {
    workingError = error instanceof Error ? error.message : "Cần đối soát revision";
  }

  const allowedTabs = new Set<CostFlowTabId>(
    finance.fullAccess
      ? [
          "overview",
          "scope",
          "ic",
          "approvals",
          "expense",
          "close",
          ...(user.role === "ADMIN" ? (["settings"] as CostFlowTabId[]) : []),
        ]
      : ["approvals"],
  );

  const activeTab: CostFlowTabId = anchor
    ? "approvals"
    : tab && allowedTabs.has(tab)
      ? tab
      : finance.fullAccess
        ? "overview"
        : "approvals";

  const isWideTab = ["ic", "expense", "approvals", "close"].includes(activeTab);

  const setTab = (next: string) => {
    const resolved = resolveTab(next);
    if (!resolved) return;
    setTabState(resolved);
    const url = new URL(window.location.href);
    url.searchParams.set("tab", resolved);
    if (resolved !== "close") {
      url.searchParams.delete("sub");
    }
    const clearedRequestAnchor = resolved !== "approvals" && url.hash.startsWith("#request-");
    if (clearedRequestAnchor) url.hash = "";
    window.history.pushState(null, "", `${url.pathname}${url.search}${url.hash}`);
    if (clearedRequestAnchor) window.dispatchEvent(new HashChangeEvent("hashchange"));
  };

  const handleCloseSubTab = (sub: CostFlowCloseSubTab) => {
    setCloseSubTab(sub);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      url.searchParams.set("tab", "close");
      if (sub === "settlement") {
        url.searchParams.delete("sub");
      } else {
        url.searchParams.set("sub", sub);
      }
      window.history.pushState(null, "", `${url.pathname}${url.search}${url.hash}`);
    }
  };

  const openApproval = (requestId: string) => {
    setTabState("approvals");
    const url = new URL(window.location.href);
    url.searchParams.set("tab", "approvals");
    url.searchParams.delete("sub");
    url.hash = `request-${requestId}`;
    window.history.pushState(null, "", `${url.pathname}${url.search}${url.hash}`);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  };

  const openAdvance = (params: {
    kind: "ADVANCE" | "VENDOR_PAYMENT";
    recipientKey: string;
    amount: string;
    title: string;
    scheduleMilestoneId?: string;
  }) => {
    setTabState("approvals");
    const url = new URL(window.location.href);
    url.searchParams.set("tab", "approvals");
    url.searchParams.delete("sub");
    url.searchParams.set("kind", params.kind);
    url.searchParams.set("recipientKey", params.recipientKey);
    url.searchParams.set("amount", params.amount);
    if (params.title) url.searchParams.set("title", params.title);
    if (params.scheduleMilestoneId) url.searchParams.set("scheduleMilestoneId", params.scheduleMilestoneId);
    url.hash = "";
    window.history.pushState(null, "", `${url.pathname}${url.search}`);
    window.dispatchEvent(new Event("popstate"));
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
    const syncFromUrl = () => {
      const params = new URL(window.location.href).searchParams;
      const next = params.get("tab");
      const sub = params.get("sub");
      const resolved = resolveTab(next, sub);
      if (resolved) setTabState(resolved);
      if (resolved === "close") {
        setCloseSubTab(resolveCloseSubTab(next, sub));
      }
    };
    window.addEventListener("popstate", syncFromUrl);
    return () => window.removeEventListener("popstate", syncFromUrl);
  }, []);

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
                <Button size="sm" onClick={() => setScopeCreateDialogOpen(true)}>
                  <Plus size={15} aria-hidden="true" />
                  Tạo báo giá mới
                </Button>
              )}

              {activeTab === "ic" && canCreate && !finance.data.closed && (
                <Link
                  className="tf-button-primary tf-button-size-sm"
                  href={worksheetHref(working ?? effective)}
                >
                  <Plus size={15} aria-hidden="true" />
                  {working ? "Tiếp tục IC" : "Tạo IC"}
                </Link>
              )}

              {activeTab === "approvals" && canCreate && !finance.data.closed && (
                <Button
                  size="sm"
                  onClick={() => {
                    setTab("approvals");
                    const url = new URL(window.location.href);
                    url.searchParams.set("tab", "approvals");
                    url.searchParams.set("openCreateRequest", "1");
                    window.history.pushState(null, "", `${url.pathname}${url.search}`);
                    window.dispatchEvent(new Event("popstate"));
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

        {/* Active Stage Workspace */}
        {finance.fullAccess && activeTab === "overview" && (
          <CostFlowOverview
            finance={finance}
            user={user}
            canCreate={canCreate}
            working={working}
            effective={effective}
            worksheetHref={worksheetHref(working ?? effective)}
            onSelectTab={setTab}
            onOpenApproval={openApproval}
            onOpenCreateQuotation={() => {
              setTab("scope");
              setScopeCreateDialogOpen(true);
            }}
            onOpenSettings={() => setSettingsDrawerOpen(true)}
          />
        )}

        {activeTab === "scope" && (
          <QuotationPanel
            userId={user.id}
            finance={finance}
            canCreate={canCreate && !finance.data.closed}
            createDialogOpen={scopeCreateDialogOpen}
            onOpenCreateChange={setScopeCreateDialogOpen}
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
