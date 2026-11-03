"use client";

import Link from "next/link";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import ActionForm from "@/components/CostFlowActionForm";
import ActualCostPanel from "@/components/ActualCostPanel";
import ApprovalRequestsPanel, { type CreateRequestIntent } from "@/components/ApprovalRequestsPanel";
import InternalCostPanel from "@/components/InternalCostPanel";
import QuotationPanel from "@/components/QuotationPanel";
import SettlementPanel from "@/components/SettlementPanel";
import CustomerLiquidationPanel from "@/components/costflow/customer/CustomerLiquidationPanel";
import CustomerAcceptanceExport from "@/components/costflow/customer/CustomerAcceptanceExport";
import FinancialLifecycleBar from "@/components/costflow/navigation/FinancialLifecycleBar";
import CostFlowActionBanner, { type CostFlowIssue } from "@/components/costflow/navigation/CostFlowActionBanner";
import PersonalWorkList from "@/components/costflow/overview/PersonalWorkList";
import FinancialSummaryCards from "@/components/costflow/overview/FinancialSummaryCards";
import { Collapsible } from "@/components/ui/Collapsible";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Field";
import { Alert, Badge, Panel, Table } from "@/components/ui/Presentation";
import { ModuleTabs } from "@/components/ui/ModuleUI";
import { workingIcRevision } from "@/lib/costflow/budgetRevisions";
import { confirmDiscardChanges } from "@/lib/ui/useDirtyGuard";
import type { CustomerAccountingReadModel } from "@/lib/costflow/customerAccounting";
import type { FinancialSummary } from "@/lib/costflow/financialSummary";
import type { CashRow, FinanceData, IcRevision, RequestPayload } from "@/lib/costflow/types";
import type { ApprovalStep } from "@/lib/workflow/approval";
import { FilePlus2, Plus } from "lucide-react";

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
  approvalEvents: { id?: string; action: string; attemptId: string | null; submittedVersion: number | null; stepIndex?: number; role?: string; actorId?: string; reason?: string; createdAt?: string | Date }[];
  decisions: { id: string; actorId: string; action: string; reason: string; createdAt: string }[];
  createdAt?: string | Date;
};

export type Finance = {
  personalWork?: import("@/lib/costflow/types").PersonalWork;
  project: { id: string; name: string; ownerId?: string; client?: { id: string; name: string } | null; members: { userId: string }[] };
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
    lines: { id: string; stableKey: string; position: number; description: string; amount: string; icRevisionId: string; icLineId: string; recipientKey: string; sourceSnapshot: unknown; evidenceManifest: { id?: string; name: string; sha256?: string }[] }[];
    recipients: { recipientKey: string; recipientType: string; displayName: string; bankName?: string | null; accountLast4?: string | null; sourceVersion?: number | null; totalAmount: string; progress: import("@/lib/costflow/paymentCash").PaymentProgress; paidOutAmount: string; remainingAmount: string }[];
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

import { KIND_LABELS, STATE_LABELS, STATE_TONES } from "@/lib/costflow/labels";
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

export type CostFlowTabId = "overview" | "scope" | "ic" | "approvals" | "expense" | "requests" | "close" | "settings";
const COSTFLOW_TABS = new Set<CostFlowTabId>(["overview", "scope", "ic", "approvals", "expense", "requests", "close", "settings"]);

function resolveTab(t: string | null | undefined): CostFlowTabId | null {
  if (!t) return null;
  if (t === "requests") return "approvals";
  return COSTFLOW_TABS.has(t as CostFlowTabId) ? (t as CostFlowTabId) : null;
}

function PersonSelect({ finance, name, label, defaultValue }: { finance: Finance; name: string; label: string; defaultValue?: string }) {
  return <Select name={name} label={label} required defaultValue={defaultValue}><option value="">Chọn người xử lý</option>{finance.users.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}</Select>;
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

export default function CostFlowPanel({ finance, user, projectHeading, initialTab }: { finance: Finance; user: { id: string; role: string }; projectHeading: ReactNode; initialTab?: string }) {
  const [tab, setTabState] = useState<CostFlowTabId | null>(resolveTab(initialTab));
  const [scopeSubTab, setScopeSubTab] = useState<"quotes" | "acceptance" | "liquidation">("quotes");
  const [createIntent, setCreateIntent] = useState<CreateRequestIntent | null>(null);
  const anchor = useSyncExternalStore(subscribeRequestAnchor, requestAnchor, serverRequestAnchor);
  const canCreate = finance.fullAccess && ["ADMIN", "ACCOUNT"].includes(user.role);
  const latestQuotation = finance.data.quotations?.at(-1);
  const pendingRequests = finance.requests.filter(request => request.state === "SUBMITTED").length;
  const myActionCount = finance.requests.filter(request => {
    const curr = request.steps[request.currentStep];
    return request.state === "SUBMITTED" && curr?.assigneeId === user.id;
  }).length;
  const effective = finance.data.revisions.find(revision => revision.effective);
  const metrics = finance.financialSummary;
  let working: ReturnType<typeof workingIcRevision> = undefined;
  let workingError = "";
  try { working = workingIcRevision(finance.data, finance.requests); } catch (error) { workingError = error instanceof Error ? error.message : "Cần đối soát revision"; }

  const tabs: [CostFlowTabId, string][] = finance.fullAccess
    ? [
        ["overview", "Tổng quan"],
        ["scope", "Scope & Báo giá"],
        ["ic", "Internal Cost"],
        ["expense", "Actual Cost"],
        ["approvals", "Hồ sơ & Trình duyệt"],
        ["close", "Tiền & Quyết toán"],
        ...(user.role === "ADMIN" ? [["settings", "Phân công"]] as [CostFlowTabId, string][] : [])
      ]
    : [["approvals", "Hồ sơ được giao"]];
  const activeTab: CostFlowTabId = anchor ? "approvals" : tab && tabs.some(([id]) => id === tab) ? tab : finance.fullAccess ? "overview" : "approvals";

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

  const setTab = (next: string) => {
    const resolved = resolveTab(next);
    if (!resolved || (resolved !== activeTab && !confirmDiscardChanges())) return false;
    setTabState(resolved);
    const url = new URL(window.location.href);
    url.searchParams.set("tab", resolved);
    const clearedRequestAnchor = resolved !== "approvals" && url.hash.startsWith("#request-");
    if (clearedRequestAnchor) url.hash = "";
    window.history.pushState(null, "", `${url.pathname}${url.search}${url.hash}`);
    if (clearedRequestAnchor) window.dispatchEvent(new HashChangeEvent("hashchange"));
    return true;
  };

  const openApproval = (requestId: string) => {
    if (!confirmDiscardChanges()) return;
    setTabState("approvals");
    const url = new URL(window.location.href);
    url.searchParams.set("tab", "approvals");
    url.hash = `request-${requestId}`;
    window.history.pushState(null, "", `${url.pathname}${url.search}${url.hash}`);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  };

  const openAdvance = (params: { kind: "ADVANCE" | "VENDOR_PAYMENT"; recipientKey: string; amount: string; title: string; scheduleMilestoneId?: string }) => {
    if (!confirmDiscardChanges()) return;
    setTabState("approvals");
    const url = new URL(window.location.href);
    url.searchParams.set("tab", "approvals");
    url.hash = "";
    window.history.pushState(null, "", `${url.pathname}${url.search}`);
    setCreateIntent(params);
  };

  const worksheetHref = (revision?: IcRevision) => {
    if (revision) {
      const draft = (finance.data.quotationDrafts ?? []).find(value => value.createdBy === user.id && (value.id === revision.pairedDraftId || value.icRevisionId === revision.id));
      if (draft) {
        const sourceId = draft.sourceQuotationId ?? draft.latestQuotationId ?? revision.quotationId;
        if (draft.workspaceMode === "ic" && sourceId) return `/projects/${finance.project.id}/costflow/quotations/${sourceId}/ic?draftId=${encodeURIComponent(draft.id)}`;
        return `/projects/${finance.project.id}/costflow/paired?draftId=${encodeURIComponent(draft.id)}`;
      }
      return `/projects/${finance.project.id}/costflow/paired?revisionId=${encodeURIComponent(revision.id)}`;
    }
    return `/projects/${finance.project.id}/costflow/paired${latestQuotation ? `?quotationId=${encodeURIComponent(latestQuotation.id)}` : ""}`;
  };

  useEffect(() => {
    const syncFromUrl = () => {
      const next = new URL(window.location.href).searchParams.get("tab");
      if (next && COSTFLOW_TABS.has(next as CostFlowTabId)) setTabState(next as CostFlowTabId);
    };
    window.addEventListener("popstate", syncFromUrl);
    return () => window.removeEventListener("popstate", syncFromUrl);
  }, []);
  useEffect(() => {
    if (activeTab === "approvals" && anchor) document.getElementById(anchor)?.scrollIntoView({ block: "start" });
  }, [activeTab, anchor]);

  return <div className="space-y-4">
    <section className="tf-costflow-hero">
      <div className="tf-costflow-hero-heading">{projectHeading}<div className="flex flex-wrap items-center gap-2">
        {activeTab === "overview" && <Button variant="secondary" onClick={() => setTab("approvals")}>Xem tất cả hồ sơ</Button>}
        {activeTab === "scope" && canCreate && !finance.data.closed && (
          <Link className="tf-button-primary tf-button-size-sm" href={worksheetHref()}>
            <Plus size={15} aria-hidden="true" />Tạo Báo giá &amp; IC mới
          </Link>
        )}
        {activeTab === "ic" && canCreate && !finance.data.closed && (
          <Link className="tf-button-primary tf-button-size-sm" href={worksheetHref(working ?? effective)}>
            <Plus size={15} aria-hidden="true" />{working ? "Tiếp tục IC" : "Tạo IC"}
          </Link>
        )}
        {activeTab === "approvals" && canCreate && !finance.data.closed && (
          <Button size="sm" onClick={() => {
            if (!confirmDiscardChanges()) return;
            setTab("approvals");
            setCreateIntent({});
          }}><FilePlus2 size={15} aria-hidden="true" />Lập hồ sơ chi</Button>
        )}
      </div></div>
      <ModuleTabs
        label="CostFlow"
        tabs={tabs.map(([id, label]) => ({
          id,
          label,
          ...(id === "approvals" ? { count: myActionCount > 0 ? myActionCount : pendingRequests } : {})
        }))}
        active={activeTab}
        onChange={setTab}
      />
    </section>

    {canCreate && !finance.data.closed && ["scope", "ic", "approvals"].includes(activeTab) && !finance.users.find(person => person.id === user.id)?.managerId && (
      <Alert tone="warning" title="Tài khoản của bạn chưa có Quản lý trực tiếp">
        Bạn vẫn lập và lưu nháp được, nhưng IC và hồ sơ chi do bạn lập chưa gửi duyệt được, vì bước Quản lý lấy theo Quản lý trực tiếp của người lập.
        {user.role === "ADMIN" && <span className="mt-2 block"><Link className="tf-link" href="/admin?tab=users">Bổ sung Quản lý trực tiếp</Link></span>}
      </Alert>
    )}

    {finance.fullAccess && (
      <FinancialLifecycleBar
        finance={finance}
        activeTab={activeTab}
        onSelectTab={setTab}
      />
    )}

    {finance.fullAccess && activeTab === "overview" && <div className="space-y-4">
      <PersonalWorkList work={finance.personalWork} empty={!working && !effective && !finance.data.closed ? {
        title: "Chưa có IC đang xử lý hoặc có hiệu lực",
        description: canCreate ? "Lập dự toán đầu tiên để bắt đầu đối chiếu ngân sách và chi phí." : "Cần Account lập IC trước khi dùng ngân sách dự án.",
        action: canCreate ? { label: "Lập Báo giá & IC", href: worksheetHref(), primary: true } : undefined,
      } : { title: "Chưa có việc đến lượt bạn", description: finance.data.closed ? "Tài chính dự án đã đóng. Bạn vẫn xem được hồ sơ và lịch sử trong phạm vi được phép." : "Các hồ sơ chưa đến lượt bạn được theo dõi riêng; số liệu tài chính vẫn cần đối chiếu.",
        action: { label: "Xem IC", href: `/projects/${finance.project.id}/costflow?tab=ic` } }}>
        <CostFlowActionBanner issues={projectIssues} />
      </PersonalWorkList>
      <FinancialSummaryCards summary={metrics} />
      <PersonalWorkList work={finance.personalWork} waiting />
      {finance.requests.length > 0 && <Collapsible title="Tra cứu hồ sơ gần đây" summary={<Badge>{Math.min(5, finance.requests.length)} hồ sơ gần đây</Badge>}>
        <Table caption="Các hồ sơ cập nhật gần đây" hideCaption className="tf-overview-request-table">
          <thead><tr><th scope="col">Hồ sơ</th><th scope="col">Loại</th><th scope="col">Trạng thái</th></tr></thead>
          <tbody>{finance.requests.slice(0, 5).map(request => <tr key={request.id}>
            <td><button type="button" className="tf-inbox-row-title text-left" onClick={() => openApproval(request.id)}>{request.title}</button></td>
            <td>{KIND_LABELS[request.kind] ?? "Hồ sơ tài chính"}</td>
            <td><Badge tone={STATE_TONES[request.state] ?? "neutral"}>{STATE_LABELS[request.state] ?? "Chưa xác định"}</Badge></td>
          </tr>)}</tbody>
        </Table>
      </Collapsible>}
    </div>}

    {activeTab === "scope" && (
      <div className="space-y-6">
        {/* Scope Sub-navigation tabs */}
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] pb-3">
          <button
            type="button"
            onClick={() => { if (scopeSubTab === "quotes" || confirmDiscardChanges()) setScopeSubTab("quotes"); }}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
              scopeSubTab === "quotes"
                ? "bg-[var(--primary)] text-white shadow-xs"
                : "bg-[var(--surface-soft)] text-[var(--text-secondary)] hover:text-[var(--foreground)]"
            }`}
          >
            Báo giá & Căn cứ {(finance.data.quotations?.length ?? 0) > 0 ? `(${finance.data.quotations?.length})` : ""}
          </button>
          <button
            type="button"
            onClick={() => { if (scopeSubTab === "acceptance" || confirmDiscardChanges()) setScopeSubTab("acceptance"); }}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
              scopeSubTab === "acceptance"
                ? "bg-[var(--primary)] text-white shadow-xs"
                : "bg-[var(--surface-soft)] text-[var(--text-secondary)] hover:text-[var(--foreground)]"
            }`}
          >
            Nghiệm thu khối lượng {finance.customerAcceptanceSnapshots.length > 0 ? `(${finance.customerAcceptanceSnapshots.length})` : ""}
          </button>
          <button
            type="button"
            onClick={() => { if (scopeSubTab === "liquidation" || confirmDiscardChanges()) setScopeSubTab("liquidation"); }}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
              scopeSubTab === "liquidation"
                ? "bg-[var(--primary)] text-white shadow-xs"
                : "bg-[var(--surface-soft)] text-[var(--text-secondary)] hover:text-[var(--foreground)]"
            }`}
          >
            Thanh lý & Công nợ AR {finance.customerAccounting.currentLiquidation ? "• Đã ký" : ""}
          </button>
        </div>

        {scopeSubTab === "quotes" && (
          <QuotationPanel
            userId={user.id}
            finance={finance}
            canCreate={canCreate && !finance.data.closed}
          />
        )}
        {scopeSubTab === "acceptance" && (
          <CustomerAcceptanceExport finance={finance} canManage={canCreate} />
        )}
        {scopeSubTab === "liquidation" && (
          <CustomerLiquidationPanel finance={finance} canManage={finance.canManageCustomerAccounting} />
        )}
      </div>
    )}
    {activeTab === "settings" && <Panel><h2 className="mb-4 font-semibold">Phân công tài chính</h2><section className="mb-6" aria-label="Kiểm tra chuỗi duyệt"><h3 className="mb-3 text-sm font-semibold">Kiểm tra chuỗi duyệt</h3><ApprovalReadiness finance={finance} isAdmin={user.role === "ADMIN"} /></section><ActionForm finance={finance} command="CONFIGURE" label="Lưu phân công"><PersonSelect finance={finance} label="Kế toán" name="accountantId" defaultValue={finance.data.config.accountantId} /><PersonSelect finance={finance} label="CEO" name="ceoId" defaultValue={finance.data.config.ceoId} /><PersonSelect finance={finance} label="Quản lý phụ trách project (đóng/mở tài chính)" name="managerId" defaultValue={finance.data.config.managerId} /><fieldset className="space-y-2 rounded-lg border border-[var(--border)] p-3"><legend className="px-1 text-sm font-semibold">Operations theo dõi thanh toán NCC</legend><p className="tf-ui-help">Chỉ thành viên đang hoạt động của Project. Phân công này không cấp quyền DD, Kế toán, xác nhận tiền hoặc đóng tài chính.</p>{finance.project.members.map(member => { const person = finance.users.find(item => item.id === member.userId); return person ? <label key={person.id} className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" name="operationUserIds" value={person.id} defaultChecked={(finance.data.config.operationUserIds ?? []).includes(person.id)} /><span>{person.name}</span></label> : null; })}</fieldset><p className="tf-ui-help">Bước Quản lý khi trình IC/hồ sơ chi lấy theo quản lý trực tiếp của người lập.</p></ActionForm></Panel>}
    {activeTab === "ic" && <InternalCostPanel finance={finance} user={user} canCreate={canCreate && !finance.data.closed} working={working} workingError={workingError} onOpenApproval={openApproval} onOpenAdvance={openAdvance} />}
    {activeTab === "expense" && <ActualCostPanel finance={finance} user={user} canCreate={canCreate} onSelectTab={setTab} />}
    {activeTab === "approvals" && <ApprovalRequestsPanel finance={finance} user={user} canCreate={canCreate} createIntent={createIntent} onConsumeCreateIntent={() => setCreateIntent(null)} />}
    {activeTab === "close" && <SettlementPanel finance={finance} user={user} canCreate={canCreate} />}
  </div>;
}
