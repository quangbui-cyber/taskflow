"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Building2,
  ExternalLink,
  FolderOpen,
  GitBranch,
  MoreHorizontal,
  Plus,
  Users,
} from "lucide-react";
import { RequestInspectionModal } from "@/components/ApprovalRequestsPanel";
import type { CostFlowCloseSubTab, Finance } from "@/components/CostFlowPanel";
import ExpenseRequestModal from "@/components/ExpenseRequestModal";
import CostFlowSettingsDrawer from "@/components/costflow/navigation/CostFlowSettingsDrawer";
import { CostFlowToastProvider } from "@/components/costflow/ui/ToastProvider";
import { ordinaryApprovalSteps } from "@/lib/costflow/approvalChain";
import { workingIcRevision } from "@/lib/costflow/budgetRevisions";
import type { IcRevision } from "@/lib/costflow/types";
import CloseView from "./CloseView";
import OverviewView from "./OverviewView";
import PlanView, { type PlanMode } from "./PlanView";
import SpendingView, { type SpendingMode } from "./SpendingView";

type MainTab = "overview" | "plan" | "spending" | "close";

function resolveInitialState(
  initialTab?: string,
  initialSubTab?: string,
): {
  tab: MainTab;
  planMode: PlanMode;
  spendingMode: SpendingMode;
  closeSub: CostFlowCloseSubTab;
} {
  const t = (initialTab ?? "").toLowerCase();
  const sub = (initialSubTab ?? "").toLowerCase();

  if (t === "scope" && (sub === "acceptance" || sub === "liquidation")) {
    return { tab: "close", planMode: "quotation", spendingMode: "requests", closeSub: sub };
  }
  if (t === "close") {
    const closeSub: CostFlowCloseSubTab =
      sub === "acceptance" || sub === "liquidation" ? sub : "settlement";
    return { tab: "close", planMode: "quotation", spendingMode: "requests", closeSub };
  }
  if (t === "scope" || t === "plan") {
    return {
      tab: "plan",
      planMode: sub === "ic" ? "ic" : "quotation",
      spendingMode: "requests",
      closeSub: "settlement",
    };
  }
  if (t === "ic") {
    return { tab: "plan", planMode: "ic", spendingMode: "requests", closeSub: "settlement" };
  }
  if (t === "approvals" || t === "requests") {
    return { tab: "spending", planMode: "quotation", spendingMode: "requests", closeSub: "settlement" };
  }
  if (t === "expense" || t === "ac" || t === "spending") {
    return {
      tab: "spending",
      planMode: "quotation",
      spendingMode: sub === "requests" ? "requests" : "ac",
      closeSub: "settlement",
    };
  }
  return { tab: "overview", planMode: "quotation", spendingMode: "requests", closeSub: "settlement" };
}

export default function CostFlowWorkspace({
  finance,
  user,
  initialTab,
  initialSubTab,
}: {
  finance: Finance;
  user: { id: string; role: string };
  initialTab?: string;
  initialSubTab?: string;
}) {
  const initial = resolveInitialState(initialTab, initialSubTab);
  const [tab, setTab] = useState<MainTab>(initial.tab);
  const [planMode, setPlanMode] = useState<PlanMode>(initial.planMode);
  const [spendingMode, setSpendingMode] = useState<SpendingMode>(initial.spendingMode);
  const [closeSub, setCloseSub] = useState<CostFlowCloseSubTab>(initial.closeSub);

  const canCreate = finance.fullAccess && ["ADMIN", "ACCOUNT"].includes(user.role);
  const [createQuotationOpen, setCreateQuotationOpen] = useState(false);
  const [createRequestOpen, setCreateRequestOpen] = useState(() => {
    if (typeof window === "undefined") return false;
    const params = new URLSearchParams(window.location.search);
    return params.get("openCreateRequest") === "1" && canCreate && !finance.data.closed;
  });
  const [inspectedRequestId, setInspectedRequestId] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    const hash = window.location.hash;
    if (!hash.startsWith("#request-")) return null;
    const id = hash.replace("#request-", "");
    return finance.requests.some(r => r.id === id) ? id : null;
  });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const latestQuotation = finance.data.quotations?.at(-1);

  let working: ReturnType<typeof workingIcRevision> = undefined;
  try {
    working = workingIcRevision(finance.data, finance.requests);
  } catch {
    working = undefined;
  }

  // Deep-link support for #request-{id} on subsequent hash changes
  useEffect(() => {
    const onHashChange = () => {
      const hash = window.location.hash;
      if (hash.startsWith("#request-")) {
        const id = hash.replace("#request-", "");
        if (finance.requests.some(r => r.id === id)) {
          setInspectedRequestId(id);
        }
      }
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [finance.requests]);

  // Close overflow menu on outside click or Escape
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  const syncUrl = (nextTab: MainTab, nextPlan?: PlanMode, nextSpend?: SpendingMode, nextClose?: CostFlowCloseSubTab) => {
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    url.searchParams.delete("tab");
    url.searchParams.delete("sub");
    if (nextTab === "plan") {
      url.searchParams.set("tab", (nextPlan ?? planMode) === "ic" ? "ic" : "scope");
    } else if (nextTab === "spending") {
      url.searchParams.set("tab", (nextSpend ?? spendingMode) === "ac" ? "expense" : "approvals");
    } else if (nextTab === "close") {
      url.searchParams.set("tab", "close");
      const sub = nextClose ?? closeSub;
      if (sub !== "settlement") url.searchParams.set("sub", sub);
    }
    window.history.replaceState(null, "", url.pathname + (url.search ? url.search : ""));
  };

  const selectTab = (next: MainTab) => {
    setTab(next);
    syncUrl(next);
  };

  const worksheetHref = (rev?: IcRevision) => {
    const params = new URLSearchParams();
    if (latestQuotation) params.set("quotationId", latestQuotation.id);
    if (rev) params.set("revisionId", rev.id);
    const qs = params.toString();
    return `/projects/${finance.project.id}/costflow/paired${qs ? `?${qs}` : ""}`;
  };

  const myPendingCount = finance.requests.filter(
    r => r.state === "SUBMITTED" && r.steps[r.currentStep]?.assigneeId === user.id,
  ).length;

  const inspectedRequest = finance.requests.find(r => r.id === inspectedRequestId) ?? null;
  const usersMap = new Map(finance.users.map(u => [u.id, u.name]));

  const creator = finance.users.find(u => u.id === user.id);
  const defaultSteps = ordinaryApprovalSteps({
    directManagerId: creator?.managerId ?? finance.data.config.managerId ?? "",
    accountantId: finance.data.config.accountantId,
    ceoId: finance.data.config.ceoId,
  });

  // Single contextual primary button
  const primaryButton = (() => {
    if (!canCreate || finance.data.closed) return null;
    if (tab === "plan") {
      return (
        <button
          type="button"
          onClick={() => setCreateQuotationOpen(true)}
          className="cfn-btn-primary"
        >
          <Plus size={14} aria-hidden="true" />
          Tạo báo giá
        </button>
      );
    }
    if (tab === "overview" || tab === "spending") {
      return (
        <button
          type="button"
          onClick={() => setCreateRequestOpen(true)}
          className="cfn-btn-primary"
        >
          <Plus size={14} aria-hidden="true" />
          Lập ĐNTU / ĐNTT
        </button>
      );
    }
    return null;
  })();

  return (
    <CostFlowToastProvider>
      <div className="cfn-page">
        {/* 1. Quiet back link */}
        <Link href={`/projects/${finance.project.id}`} className="cfn-back">
          <ArrowLeft size={13} aria-hidden="true" />
          {finance.project.name}
        </Link>

        {/* 2. Clean 1-line header */}
        <header className="cfn-header">
          <div className="cfn-title-group">
            <h1 className="cfn-title">Tài chính dự án</h1>
            <span className={`cfn-status ${finance.data.closed ? "" : "is-ok"}`}>
              {finance.data.closed ? "Đã đóng" : "Đang triển khai"}
            </span>
          </div>

          <div className="cfn-actions">
            {primaryButton}

            <div className="relative" ref={menuRef}>
              <button
                type="button"
                onClick={() => setMenuOpen(o => !o)}
                className="cfn-btn-icon"
                aria-label="Tùy chọn khác"
                aria-expanded={menuOpen}
                aria-haspopup="menu"
              >
                <MoreHorizontal size={16} aria-hidden="true" />
              </button>

              {menuOpen && (
                <div className="cfn-menu" role="menu">
                  {user.role === "ADMIN" && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        setSettingsOpen(true);
                      }}
                      className="cfn-menu-item"
                    >
                      <Users size={14} className="text-[#6b7280]" aria-hidden="true" />
                      Phân công tài chính
                    </button>
                  )}
                  <Link
                    href={worksheetHref(working)}
                    role="menuitem"
                    onClick={() => setMenuOpen(false)}
                    className="cfn-menu-item"
                  >
                    <ExternalLink size={14} className="text-[#6b7280]" aria-hidden="true" />
                    Mở bảng tính chi tiết
                  </Link>
                  <Link
                    href="/vendors"
                    role="menuitem"
                    onClick={() => setMenuOpen(false)}
                    className="cfn-menu-item"
                  >
                    <Building2 size={14} className="text-[#6b7280]" aria-hidden="true" />
                    Danh bạ nhà cung cấp
                  </Link>
                  <div className="cfn-menu-sep" />
                  <Link
                    href={`/projects/${finance.project.id}/files`}
                    role="menuitem"
                    onClick={() => setMenuOpen(false)}
                    className="cfn-menu-item"
                  >
                    <FolderOpen size={14} className="text-[#6b7280]" aria-hidden="true" />
                    Tài liệu dự án
                  </Link>
                  <Link
                    href="/workflow"
                    role="menuitem"
                    onClick={() => setMenuOpen(false)}
                    className="cfn-menu-item"
                  >
                    <GitBranch size={14} className="text-[#6b7280]" aria-hidden="true" />
                    Luồng phê duyệt
                  </Link>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* 3. ONLY 4 clean underline tabs */}
        <nav className="cfn-nav" aria-label="Điều hướng tài chính">
          <button
            type="button"
            onClick={() => selectTab("overview")}
            className={`cfn-nav-item ${tab === "overview" ? "is-active" : ""}`}
            aria-current={tab === "overview" ? "page" : undefined}
          >
            Tổng quan
          </button>
          <button
            type="button"
            onClick={() => selectTab("plan")}
            className={`cfn-nav-item ${tab === "plan" ? "is-active" : ""}`}
            aria-current={tab === "plan" ? "page" : undefined}
          >
            Báo giá & Dự toán
          </button>
          <button
            type="button"
            onClick={() => selectTab("spending")}
            className={`cfn-nav-item ${tab === "spending" ? "is-active" : ""}`}
            aria-current={tab === "spending" ? "page" : undefined}
          >
            Chi phí & Duyệt
            {myPendingCount > 0 && <span className="cfn-nav-count">{myPendingCount}</span>}
          </button>
          <button
            type="button"
            onClick={() => selectTab("close")}
            className={`cfn-nav-item ${tab === "close" ? "is-active" : ""}`}
            aria-current={tab === "close" ? "page" : undefined}
          >
            Quyết toán
          </button>
        </nav>

        {/* 4. Focused Tab Content */}
        <main>
          {tab === "overview" && (
            <OverviewView
              finance={finance}
              user={user}
              onInspectRequest={id => setInspectedRequestId(id)}
              onNavigate={target => {
                if (target.tab === "plan") {
                  const nextMode = target.sub ?? "quotation";
                  setPlanMode(nextMode);
                  setTab("plan");
                  syncUrl("plan", nextMode);
                } else if (target.tab === "spending") {
                  const nextMode = target.sub ?? "requests";
                  setSpendingMode(nextMode);
                  setTab("spending");
                  syncUrl("spending", undefined, nextMode);
                } else if (target.tab === "close") {
                  const nextSub = target.sub ?? "settlement";
                  setCloseSub(nextSub);
                  setTab("close");
                  syncUrl("close", undefined, undefined, nextSub);
                }
              }}
            />
          )}

          {tab === "plan" && (
            <PlanView
              finance={finance}
              mode={planMode}
              onModeChange={m => {
                setPlanMode(m);
                syncUrl("plan", m);
              }}
              canCreate={canCreate}
              working={working}
              worksheetHref={worksheetHref}
              createQuotationOpen={createQuotationOpen}
              onCreateQuotationOpenChange={setCreateQuotationOpen}
              onOpenAdvance={() => {
                setTab("spending");
                setSpendingMode("requests");
                setCreateRequestOpen(true);
              }}
            />
          )}

          {tab === "spending" && (
            <SpendingView
              finance={finance}
              user={user}
              mode={spendingMode}
              onModeChange={m => {
                setSpendingMode(m);
                syncUrl("spending", undefined, m);
              }}
              canCreate={canCreate}
              createRequestOpen={createRequestOpen}
              onCreateRequestOpenChange={setCreateRequestOpen}
              inspectedRequestId={inspectedRequestId}
              onInspectedRequestIdChange={setInspectedRequestId}
            />
          )}

          {tab === "close" && (
            <CloseView
              finance={finance}
              user={user}
              canCreate={canCreate}
              subTab={closeSub}
              onSubTabChange={sub => {
                setCloseSub(sub);
                syncUrl("close", undefined, undefined, sub);
              }}
            />
          )}
        </main>

        {/* Global Modals & Settings Drawer (work from Overview too) */}
        {tab !== "spending" && inspectedRequest && (
          <RequestInspectionModal
            open={true}
            finance={finance}
            request={inspectedRequest}
            user={user}
            usersMap={usersMap}
            projectedSteps={inspectedRequest.steps.length ? inspectedRequest.steps : defaultSteps}
            onClose={() => setInspectedRequestId(null)}
          />
        )}

        {tab !== "spending" && canCreate && (
          <ExpenseRequestModal
            open={createRequestOpen}
            onClose={() => setCreateRequestOpen(false)}
            finance={finance}
            user={user}
            canCreate={canCreate}
          />
        )}

        <CostFlowSettingsDrawer
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          finance={finance}
        />
      </div>
    </CostFlowToastProvider>
  );
}
