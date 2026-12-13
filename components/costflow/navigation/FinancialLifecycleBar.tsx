"use client";

import { useEffect, useMemo, useRef } from "react";
import {
  Calculator,
  Check,
  ChevronRight,
  FileCheck,
  FileText,
  Landmark,
  LayoutDashboard,
  Receipt,
} from "lucide-react";
import type { CostFlowTabId, Finance } from "@/components/CostFlowPanel";
import { STATE_LABELS } from "@/lib/costflow/labels";
import { displayMoney } from "@/lib/costflow/money";
import { projectQuotation } from "@/lib/costflow/quotationProjection";

type Props = {
  finance: Finance;
  userId?: string;
  activeTab: CostFlowTabId;
  onSelectTab: (tab: CostFlowTabId) => void;
};

type StageConfig = {
  id: CostFlowTabId;
  stepNumber: number;
  label: string;
  icon: typeof FileText;
  isCompleted: boolean;
  isCurrentProjectStage: boolean;
  summaryText: string;
  count?: number;
  countUrgent?: boolean;
  hasWarningDot?: boolean;
};

export default function FinancialLifecycleBar({
  finance,
  userId,
  activeTab,
  onSelectTab,
}: Props) {
  const lifecycleBarRef = useRef<HTMLElement>(null);
  const data = finance.data;
  const requests = finance.requests;
  const quotations = useMemo(() => finance.data.quotations ?? [], [finance.data.quotations]);
  const actualCostLines = useMemo(() => finance.actualCosts?.lines ?? [], [finance.actualCosts?.lines]);
  const latestQuotation = quotations.at(-1);
  const effectiveRevision = data.revisions?.find(r => r.effective);
  const isClosed = !!data.closed;

  const latestQuotationGross = useMemo(() => {
    if (!latestQuotation) return null;
    try {
      return projectQuotation(latestQuotation).amount.gross;
    } catch {
      return null;
    }
  }, [latestQuotation]);

  const effectiveIcNet = finance.financialSummary?.ic.value ?? null;
  const requestSummary = useMemo(() => Object.entries(STATE_LABELS).flatMap(([state, label]) => {
    const count = requests.filter(request => request.state === state).length;
    return count ? [`${count} ${label.toLocaleLowerCase("vi-VN")}`] : [];
  }).join(" · "), [requests]);

  const pendingRequests = useMemo(
    () => requests.filter(r => r.state === "SUBMITTED").length,
    [requests],
  );

  const myActionCount = useMemo(() => {
    if (!userId) return 0;
    return requests.filter(request => {
      const curr = request.steps[request.currentStep];
      return request.state === "SUBMITTED" && curr?.assigneeId === userId;
    }).length;
  }, [requests, userId]);

  const missingEvidence = useMemo(
    () => actualCostLines.filter(line => line.missingEvidenceWarnings.length > 0).length,
    [actualCostLines],
  );

  // Determine current organizational stage index (1-based: 1 to 5)
  const currentProjectStageIndex = useMemo(() => {
    if (isClosed) return 5;
    if (finance.customerAccounting?.currentLiquidation?.documentNumber) return 5;
    if (actualCostLines.length > 0) return 4;
    if (effectiveRevision) return 3;
    if (quotations.length > 0) return 2;
    return 1;
  }, [isClosed, finance.customerAccounting, actualCostLines.length, effectiveRevision, quotations.length]);

  const stages: StageConfig[] = useMemo(() => {
    const approvalsBadge = myActionCount > 0 ? myActionCount : pendingRequests;
    return [
      {
        id: "overview",
        stepNumber: 0,
        label: "Tổng quan",
        icon: LayoutDashboard,
        isCompleted: false,
        isCurrentProjectStage: false,
        summaryText: "Bảng điều hành tài chính dự án",
      },
      {
        id: "scope",
        stepNumber: 1,
        label: "Báo giá & Scope",
        icon: FileText,
        isCompleted: quotations.length > 0,
        isCurrentProjectStage: currentProjectStageIndex === 1,
        summaryText: latestQuotation
          ? `BG-${latestQuotation.number}${latestQuotationGross ? ` · ${displayMoney(latestQuotationGross)} gồm VAT` : ""}`
          : "Chưa có báo giá",
      },
      {
        id: "ic",
        stepNumber: 2,
        label: "Dự toán IC",
        icon: Calculator,
        isCompleted: !!effectiveRevision,
        isCurrentProjectStage: currentProjectStageIndex === 2,
        summaryText: effectiveRevision
          ? `IC-R${effectiveRevision.number} · ${effectiveIcNet !== null ? `${displayMoney(effectiveIcNet)} trước VAT` : "Chưa đủ dữ liệu"}`
          : quotations.length > 0
            ? "Cần lập dự toán"
            : "Chờ báo giá",
      },
      {
        id: "approvals",
        stepNumber: 3,
        label: "Hồ sơ & Trình duyệt",
        icon: FileCheck,
        isCompleted: requests.some(r => r.state === "APPROVED"),
        isCurrentProjectStage: currentProjectStageIndex === 3,
        summaryText: myActionCount > 0
          ? `${myActionCount} hồ sơ chờ bạn duyệt`
          : pendingRequests > 0
            ? `${pendingRequests} hồ sơ đang duyệt`
            : requests.length > 0
              ? requestSummary
              : "Chưa có hồ sơ",
        count: approvalsBadge,
        countUrgent: myActionCount > 0,
      },
      {
        id: "expense",
        stepNumber: 4,
        label: "Chi phí thực tế (AC)",
        icon: Receipt,
        isCompleted: actualCostLines.length > 0 && missingEvidence === 0,
        isCurrentProjectStage: currentProjectStageIndex === 4,
        summaryText: missingEvidence > 0
          ? `Thiếu ${missingEvidence} chứng từ`
          : actualCostLines.length > 0
            ? `${actualCostLines.length} khoản chi`
            : "Chưa phát sinh",
        hasWarningDot: missingEvidence > 0,
      },
      {
        id: "close",
        stepNumber: 5,
        label: "Quyết toán & Thu chi",
        icon: Landmark,
        isCompleted: isClosed,
        isCurrentProjectStage: currentProjectStageIndex === 5,
        summaryText: isClosed
          ? "Đã đóng tài chính"
          : finance.customerAccounting?.currentLiquidation?.documentNumber
            ? "Đang thanh lý & quyết toán"
            : "Chưa quyết toán",
      },
    ];
  }, [
    quotations,
    latestQuotation,
    latestQuotationGross,
    effectiveRevision,
    effectiveIcNet,
    requests,
    requestSummary,
    pendingRequests,
    myActionCount,
    actualCostLines,
    missingEvidence,
    isClosed,
    finance.customerAccounting,
    currentProjectStageIndex,
  ]);

  useEffect(() => {
    const scroller = lifecycleBarRef.current;
    const stageId = stages.some(stage => stage.id === activeTab)
      ? activeTab
      : stages.find(stage => stage.isCurrentProjectStage)?.id;
    const selected = stageId
      ? scroller?.querySelector<HTMLButtonElement>(`[data-stage-id="${stageId}"]`)
      : null;
    if (!scroller || !selected) return;

    // Measure against the scroller itself so the result does not depend on offsetParent.
    const selectedStart = selected.getBoundingClientRect().left
      - scroller.getBoundingClientRect().left
      + scroller.scrollLeft;
    const selectedEnd = selectedStart + selected.offsetWidth;
    const visibleStart = scroller.scrollLeft;
    const visibleEnd = visibleStart + scroller.clientWidth;
    if (selectedStart >= visibleStart && selectedEnd <= visibleEnd) return;

    scroller.scrollTo({
      left: Math.max(0, selectedStart - (scroller.clientWidth - selected.offsetWidth) / 2),
      behavior: "auto",
    });
  }, [activeTab, stages]);

  return (
    <nav ref={lifecycleBarRef} className="cf-lifecycle-nav" aria-label="Tiến trình và điều hướng tài chính">
      <ol className="tf-lifecycle-steps">
        {stages.map((stage, idx) => {
          const isSelected = activeTab === stage.id;
          const Icon = stage.icon;
          const isOverview = stage.stepNumber === 0;

          return (
            <li key={stage.id} className="cf-lifecycle-item">
              <button
                type="button"
                onClick={() => onSelectTab(stage.id)}
                data-stage-id={stage.id}
                title={stage.summaryText}
                aria-current={isSelected ? "step" : undefined}
                className={`cf-lifecycle-tab ${isSelected ? "is-active" : ""}`}
              >
                {isOverview ? (
                  <Icon size={16} aria-hidden="true" />
                ) : (
                  <span
                    className={`cf-stage-dot ${
                      stage.isCompleted
                        ? "is-completed"
                        : stage.isCurrentProjectStage
                          ? "is-current"
                          : ""
                    }`}
                    aria-hidden="true"
                  >
                    {stage.isCompleted ? (
                      <Check size={12} strokeWidth={2.8} />
                    ) : (
                      stage.stepNumber
                    )}
                  </span>
                )}

                <span>{stage.label}</span>

                {typeof stage.count === "number" && stage.count > 0 && (
                  <span
                    className={`inline-flex min-w-5 items-center justify-center rounded-full px-1.5 py-0.5 text-xs font-semibold tabular-nums ${
                      stage.countUrgent
                        ? "bg-[var(--cf-warning-bg)] text-[var(--cf-warning-text)] border border-[var(--cf-warning-border)]"
                        : "bg-[var(--cf-surface-subtle)] text-[var(--cf-ink-secondary)] border border-[var(--cf-border)]"
                    }`}
                  >
                    {stage.count}
                  </span>
                )}

                {stage.hasWarningDot && (
                  <span
                    className="cf-lifecycle-alert-dot"
                    title={stage.summaryText}
                    aria-label={stage.summaryText}
                  />
                )}
              </button>

              {isOverview ? (
                <span
                  className="mx-1.5 my-2.5 w-px bg-[var(--cf-border)] shrink-0"
                  aria-hidden="true"
                />
              ) : (
                idx < stages.length - 1 && (
                  <span className="cf-lifecycle-divider" aria-hidden="true">
                    <ChevronRight size={13} />
                  </span>
                )
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
