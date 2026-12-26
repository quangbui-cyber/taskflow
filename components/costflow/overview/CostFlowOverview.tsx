"use client";

import Link from "next/link";
import { useMemo } from "react";
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Circle,
  FileText,
  Plus,
} from "lucide-react";
import type { CostFlowTabId, Finance, Request } from "@/components/CostFlowPanel";
import CostFlowActionBanner from "@/components/costflow/navigation/CostFlowActionBanner";
import { MoneyCell } from "@/components/costflow/ui/MoneyCell";
import { SectionCard } from "@/components/costflow/ui/SectionCard";
import { StatusPill, type StatusTone } from "@/components/costflow/ui/StatusPill";
import { Button } from "@/components/ui/Button";
import { Table } from "@/components/ui/Presentation";
import { completeIcLines } from "@/lib/costflow/budgetDraft";
import { KIND_LABELS, STATE_LABELS, STATE_TONES } from "@/lib/costflow/labels";
import { displayMoney, totals } from "@/lib/costflow/money";
import { projectQuotation } from "@/lib/costflow/quotationProjection";
import type { IcRevision } from "@/lib/costflow/types";

type CostFlowOverviewProps = {
  finance: Finance;
  user: { id: string; role: string };
  canCreate: boolean;
  working?: IcRevision;
  effective?: IcRevision;
  worksheetHref: string;
  onSelectTab: (tab: CostFlowTabId) => void;
  onOpenApproval: (requestId: string) => void;
  onOpenCreateQuotation: () => void;
  onOpenSettings: () => void;
};

const REVENUE_SOURCE_LABEL: Record<string, string> = {
  SIGNED_LIQUIDATION_NET: "Thanh lý đã ký",
  FINALIZED_QUOTATION_NET: "Báo giá chốt",
  CURRENT_PO_NET: "PO hiện hành",
  NO_REVENUE_SOURCE: "Chưa có nguồn doanh thu",
};

function parseBigIntSafe(value: string | null | undefined): bigint | null {
  if (!value || !/^-?\d+$/.test(value)) return null;
  return BigInt(value);
}

function formatRatioPercent(numerator: bigint, denominator: bigint): number | null {
  if (denominator <= BigInt(0)) return null;
  const scaled = (numerator * BigInt(1000) + denominator / BigInt(2)) / denominator;
  return Number(scaled) / 10;
}

function resolveRequestAmount(
  request: Request,
  paymentDossiers?: Finance["paymentDossiers"],
): string | null {
  if (request.kind === "ACTUAL_COST_APPROVAL" && request.payload.totalGross) {
    return String(request.payload.totalGross);
  }
  if (request.payload.amount) {
    return String(request.payload.amount);
  }
  const dossier = paymentDossiers?.find(item => item.requestId === request.id);
  if (dossier?.totalAmount && /^\d+$/.test(dossier.totalAmount)) {
    return dossier.totalAmount;
  }
  if (dossier?.lines.length) {
    const sum = dossier.lines.reduce((acc, line) => {
      const amount = parseBigIntSafe(line.amount);
      return amount !== null ? acc + amount : acc;
    }, BigInt(0));
    return sum > BigInt(0) ? sum.toString() : null;
  }
  return null;
}

function mapStateTone(state: string): StatusTone {
  const mapped = STATE_TONES[state];
  if (mapped === "success" || mapped === "warning" || mapped === "danger" || mapped === "info") {
    return mapped;
  }
  return "neutral";
}

export default function CostFlowOverview({
  finance,
  user,
  canCreate,
  working,
  effective,
  worksheetHref,
  onSelectTab,
  onOpenApproval,
  onOpenCreateQuotation,
  onOpenSettings,
}: CostFlowOverviewProps) {
  const quotations = useMemo(() => finance.data.quotations ?? [], [finance.data.quotations]);
  const latestQuotation = quotations.at(-1);
  const actualCostLines = useMemo(() => finance.actualCosts?.lines ?? [], [finance.actualCosts?.lines]);
  const metrics = finance.customerAccounting.margin;
  const receivable = finance.customerAccounting.receivable;
  const users = useMemo(() => new Map(finance.users.map(person => [person.id, person.name])), [finance.users]);

  const latestQuotationGross = useMemo(() => {
    if (!latestQuotation) return null;
    try {
      return projectQuotation(latestQuotation).amount.gross;
    } catch {
      return null;
    }
  }, [latestQuotation]);

  const effectiveIcNet = useMemo(() => {
    if (!effective) return null;
    try {
      return totals(completeIcLines(effective.lines).map(line => line.cost)).net;
    } catch {
      return null;
    }
  }, [effective]);

  const cashTotal = useMemo(() => {
    return finance.cash.reduce((sum, row) => {
      const amount = Number(row.amount || 0);
      return sum + (row.direction === "IN" ? -amount : amount);
    }, 0);
  }, [finance.cash]);

  const missingEvidenceCount = useMemo(
    () => actualCostLines.filter(line => line.missingEvidenceWarnings.length > 0).length,
    [actualCostLines],
  );

  const pendingRequests = useMemo(
    () => finance.requests.filter(request => request.state === "SUBMITTED"),
    [finance.requests],
  );

  const myPendingRequests = useMemo(
    () =>
      pendingRequests.filter(request => {
        const curr = request.steps[request.currentStep];
        return curr?.assigneeId === user.id;
      }),
    [pendingRequests, user.id],
  );

  // Projected Margin % comparing Revenue Net vs Effective IC Net
  const projectedMargin = useMemo(() => {
    const rev = parseBigIntSafe(metrics.revenueNet);
    const ic = parseBigIntSafe(effectiveIcNet);
    if (rev === null || ic === null || rev <= BigInt(0)) return null;
    const pct = formatRatioPercent(rev - ic, rev);
    if (pct === null) return null;
    const tone: StatusTone = pct < 0 ? "danger" : pct < 25 ? "warning" : "success";
    return { percent: pct.toFixed(1), tone };
  }, [metrics.revenueNet, effectiveIcNet]);

  // Budget Burn % comparing AC Net vs Effective IC Net
  const budgetBurn = useMemo(() => {
    const ac = parseBigIntSafe(metrics.incurredNet);
    const ic = parseBigIntSafe(effectiveIcNet);
    if (ac === null || ic === null || ic <= BigInt(0)) return null;
    const pct = formatRatioPercent(ac, ic);
    if (pct === null) return null;
    const clampedWidth = Math.max(0, Math.min(100, pct));
    const stateClass = pct > 100 ? "is-danger" : pct > 90 ? "is-warning" : "";
    return { percent: pct.toFixed(1), clampedWidth, stateClass };
  }, [metrics.incurredNet, effectiveIcNet]);

  // Customer collection %
  const collectionPercent = useMemo(() => {
    const collected = parseBigIntSafe(receivable.collectedGross);
    const target = parseBigIntSafe(receivable.targetGross);
    if (collected === null || target === null || target <= BigInt(0)) return 0;
    const pct = formatRatioPercent(collected, target);
    return pct === null ? 0 : Math.max(0, Math.min(100, Math.round(pct)));
  }, [receivable.collectedGross, receivable.targetGross]);

  const hasRevenue = metrics.source !== "NO_REVENUE_SOURCE";
  const revenueSourceHint =
    metrics.source === "FINALIZED_QUOTATION_NET" && latestQuotation
      ? `BG-${latestQuotation.number}`
      : REVENUE_SOURCE_LABEL[metrics.source] ?? "Doanh thu";

  const readinessGates: {
    id: CostFlowTabId;
    label: string;
    detail: string;
    state: "done" | "attention" | "idle";
  }[] = [
    {
      id: "scope",
      label: "1. Báo giá & Scope",
      detail: latestQuotation ? `BG-${String(latestQuotation.number).padStart(2, "0")}` : "Chưa có báo giá",
      state: quotations.length > 0 ? "done" : "idle",
    },
    {
      id: "ic",
      label: "2. Dự toán IC hiệu lực",
      detail: effective
        ? `IC-R${effective.number}`
        : working
          ? `IC-R${working.number} chờ duyệt`
          : "Chưa lập IC",
      state: effective ? "done" : working ? "attention" : "idle",
    },
    {
      id: "approvals",
      label: "3. Hồ sơ & Trình duyệt",
      detail:
        myPendingRequests.length > 0
          ? `${myPendingRequests.length} chờ bạn duyệt`
          : pendingRequests.length > 0
            ? `${pendingRequests.length} đang duyệt`
            : finance.requests.length > 0
              ? `${finance.requests.length} hồ sơ`
              : "Chưa có hồ sơ",
      state:
        myPendingRequests.length > 0
          ? "attention"
          : finance.requests.some(request => request.state === "APPROVED")
            ? "done"
            : "idle",
    },
    {
      id: "expense",
      label: "4. Chứng từ thực chi AC",
      detail:
        missingEvidenceCount > 0
          ? `Thiếu ${missingEvidenceCount} chứng từ`
          : actualCostLines.length > 0
            ? "Đủ chứng từ"
            : "Chưa phát sinh",
      state:
        missingEvidenceCount > 0
          ? "attention"
          : actualCostLines.length > 0
            ? "done"
            : "idle",
    },
    {
      id: "close",
      label: "5. Thanh lý AR & Đóng",
      detail: finance.data.closed
        ? "Đã đóng"
        : receivable.targetGross !== "0"
          ? `Thu KH ${collectionPercent}%`
          : "Chưa thanh lý",
      state: finance.data.closed
        ? "done"
        : finance.customerAccounting.currentLiquidation
          ? "attention"
          : "idle",
    },
  ];

  const recentRequests = finance.requests.slice(0, 8);

  return (
    <div className="space-y-4">
      <CostFlowActionBanner
        finance={finance}
        user={user}
        onSelectTab={onSelectTab}
        onOpenCreateQuotation={onOpenCreateQuotation}
        worksheetHref={worksheetHref}
      />

      {/* 4-Column Harmonized Financial Scorecard */}
      <section className="cf-scorecard" aria-label="Chỉ số tài chính dự án">
        <div className="cf-scorecard-cell">
          <div className="cf-scorecard-head">
            <span className="cf-scorecard-label">Doanh thu & Báo giá (Bán)</span>
            <span className="cf-basis-tag">NET</span>
          </div>
          <div className="cf-scorecard-value">
            {hasRevenue ? displayMoney(metrics.revenueNet) : "Chưa có"}
          </div>
          <div className="cf-scorecard-meta">
            <span>{revenueSourceHint}</span>
            {latestQuotationGross && (
              <>
                <span aria-hidden="true">·</span>
                <span>Gross {displayMoney(latestQuotationGross)}</span>
              </>
            )}
          </div>
        </div>

        <div className="cf-scorecard-cell">
          <div className="cf-scorecard-head">
            <span className="cf-scorecard-label">Dự toán IC (Ngân sách mua)</span>
            <span className="cf-basis-tag">NET</span>
          </div>
          <div className="cf-scorecard-value">
            {effectiveIcNet ? displayMoney(effectiveIcNet) : "Chưa có"}
          </div>
          <div className="cf-scorecard-meta">
            <span>{effective ? `IC-R${effective.number}` : "Cần Quản lý duyệt"}</span>
            {projectedMargin && (
              <StatusPill tone={projectedMargin.tone}>
                Margin {projectedMargin.percent}%
              </StatusPill>
            )}
          </div>
        </div>

        <div className="cf-scorecard-cell">
          <div className="cf-scorecard-head">
            <span className="cf-scorecard-label">Chi phí thực tế AC (Phát sinh)</span>
            <span className="cf-basis-tag">NET</span>
          </div>
          <div className="cf-scorecard-value">{displayMoney(metrics.incurredNet)}</div>
          <div className="space-y-1.5">
            {budgetBurn && (
              <div
                className="cf-burn-track"
                title={`Đã tiêu thụ ${budgetBurn.percent}% ngân sách IC`}
              >
                <div
                  className={`cf-burn-fill ${budgetBurn.stateClass}`.trim()}
                  style={{ width: `${budgetBurn.clampedWidth}%` }}
                />
              </div>
            )}
            <div className="cf-scorecard-meta">
              <span>{actualCostLines.length} khoản chi</span>
              {budgetBurn && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{budgetBurn.percent}% IC</span>
                </>
              )}
              {missingEvidenceCount > 0 && (
                <StatusPill tone="warning">Thiếu {missingEvidenceCount} CT</StatusPill>
              )}
            </div>
          </div>
        </div>

        <div className="cf-scorecard-cell">
          <div className="cf-scorecard-head">
            <span className="cf-scorecard-label">Dòng tiền thực tế (Thu / Chi)</span>
            <span className="cf-basis-tag">GROSS</span>
          </div>
          <div className="cf-scorecard-value">{displayMoney(String(cashTotal))}</div>
          <div className="cf-scorecard-meta">
            <span>{finance.cash.length} giao dịch</span>
            <span aria-hidden="true">·</span>
            <span>Thu KH: {displayMoney(receivable.collectedGross)}</span>
          </div>
        </div>
      </section>

      {/* Asymmetric 70/30 Executive Grid */}
      <div className="cf-overview-grid">
        <div className="min-w-0 space-y-4">
          {myPendingRequests.length > 0 && (
            <SectionCard
              title="Chờ bạn xử lý"
              subtitle="Các hồ sơ đang ở bước duyệt của bạn."
              badge={<StatusPill tone="warning" dot>{myPendingRequests.length} cần duyệt</StatusPill>}
              noPadding
            >
              <ul className="divide-y divide-[var(--cf-border)]">
                {myPendingRequests.map(request => {
                  const amount = resolveRequestAmount(request, finance.paymentDossiers);
                  return (
                    <li
                      key={request.id}
                      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 hover:bg-[var(--cf-surface-hover)]"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <StatusPill tone="neutral">
                            {KIND_LABELS[request.kind] ?? request.kind}
                          </StatusPill>
                          <span className="text-xs text-[var(--cf-ink-muted)]">
                            {users.get(request.creatorId) ?? "Thành viên"}
                          </span>
                        </div>
                        <p className="mt-1 truncate text-sm font-semibold text-[var(--cf-ink)]">
                          {request.title}
                        </p>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        {amount && <MoneyCell value={amount} size="sm" />}
                        <Button
                          size="sm"
                          onClick={() => onOpenApproval(request.id)}
                        >
                          Xem & duyệt
                          <ArrowRight size={14} aria-hidden="true" />
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </SectionCard>
          )}

          <SectionCard
            title={finance.data.revisions.length || finance.requests.length ? "Hồ sơ gần đây" : "Bắt đầu ngân sách dự án"}
            subtitle="Theo dõi dự toán, đề nghị chi và quyết toán trong cùng project."
            action={
              finance.requests.length > 0 ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => onSelectTab("approvals")}
                >
                  Xem tất cả ({finance.requests.length})
                  <ArrowRight size={14} aria-hidden="true" />
                </Button>
              ) : undefined
            }
            noPadding={finance.requests.length > 0}
          >
            {recentRequests.length > 0 ? (
              <Table caption="Các hồ sơ cập nhật gần đây" hideCaption className="tf-overview-request-table">
                <thead>
                  <tr>
                    <th scope="col">Hồ sơ</th>
                    <th scope="col">Loại</th>
                    <th scope="col" className="text-right">Số tiền</th>
                    <th scope="col">Trạng thái</th>
                  </tr>
                </thead>
                <tbody>
                  {recentRequests.map(request => {
                    const amount = resolveRequestAmount(request, finance.paymentDossiers);
                    return (
                      <tr key={request.id}>
                        <td>
                          <button
                            type="button"
                            className="tf-inbox-row-title text-left"
                            onClick={() => onOpenApproval(request.id)}
                          >
                            {request.title}
                          </button>
                          <span className="text-xs text-[var(--cf-ink-muted)]">
                            {users.get(request.creatorId) ?? "Thành viên"}
                          </span>
                        </td>
                        <td>
                          <StatusPill tone="neutral">
                            {KIND_LABELS[request.kind] ?? request.kind}
                          </StatusPill>
                        </td>
                        <td className="text-right">
                          <MoneyCell value={amount} size="sm" />
                        </td>
                        <td>
                          <StatusPill tone={mapStateTone(request.state)} dot>
                            {STATE_LABELS[request.state] ?? request.state}
                          </StatusPill>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </Table>
            ) : (
              <div className="py-6">
                <p className="text-base font-semibold text-[var(--cf-ink)]">
                  Project chưa có dự toán IC hoặc hồ sơ chi
                </p>
                <p className="mt-1.5 max-w-lg text-sm text-[var(--cf-ink-secondary)]">
                  Bắt đầu bằng việc lập báo giá khách hàng hoặc dự toán chi phí nội bộ (IC) cho từng hạng mục.
                </p>
                {canCreate && !finance.data.closed && (
                  <div className="mt-5 flex flex-wrap gap-2">
                    <Link className="tf-button-primary tf-button-size-sm" href={worksheetHref}>
                      <Plus size={15} aria-hidden="true" />
                      Tạo IC đầu tiên
                    </Link>
                    {quotations.length === 0 && (
                      <Button variant="secondary" size="sm" onClick={onOpenCreateQuotation}>
                        Tạo báo giá mới
                      </Button>
                    )}
                  </div>
                )}
              </div>
            )}
          </SectionCard>
        </div>

        {/* Right Governance & Financial Gates Column */}
        <aside className="space-y-4">
          <SectionCard
            title="Cổng kiểm soát tài chính"
            subtitle="Bấm vào từng bước để mở màn hình xử lý."
            noPadding
          >
            <div className="cf-readiness-list">
              {readinessGates.map(gate => (
                <button
                  key={gate.id}
                  type="button"
                  onClick={() => onSelectTab(gate.id)}
                  className="cf-readiness-row"
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    {gate.state === "done" ? (
                      <CheckCircle2
                        size={16}
                        className="shrink-0 text-[var(--cf-success-text)]"
                        aria-hidden="true"
                      />
                    ) : gate.state === "attention" ? (
                      <AlertCircle
                        size={16}
                        className="shrink-0 text-[var(--cf-warning-text)]"
                        aria-hidden="true"
                      />
                    ) : (
                      <Circle
                        size={16}
                        className="shrink-0 text-[var(--cf-ink-muted)]"
                        aria-hidden="true"
                      />
                    )}
                    <span className="truncate text-sm font-medium text-[var(--cf-ink)]">
                      {gate.label}
                    </span>
                  </span>
                  <span
                    className={`shrink-0 text-xs font-semibold ${
                      gate.state === "attention"
                        ? "text-[var(--cf-warning-text)]"
                        : gate.state === "done"
                          ? "text-[var(--cf-success-text)]"
                          : "text-[var(--cf-ink-muted)]"
                    }`}
                  >
                    {gate.detail}
                  </span>
                </button>
              ))}
            </div>
          </SectionCard>

          <SectionCard
            title="Điều phối & Tài liệu"
            action={
              user.role === "ADMIN" ? (
                <Button variant="secondary" size="sm" onClick={onOpenSettings}>
                  Phân công
                </Button>
              ) : undefined
            }
          >
            <dl className="space-y-3 text-sm">
              {[
                ["Kế toán", finance.data.config.accountantId],
                ["CEO", finance.data.config.ceoId],
                ["Quản lý đóng/mở", finance.data.config.managerId],
              ].map(([roleLabel, userId]) => {
                const assignedName = users.get(userId);
                return (
                  <div key={roleLabel} className="flex items-center justify-between gap-3">
                    <dt className="text-xs text-[var(--cf-ink-muted)]">{roleLabel}</dt>
                    <dd
                      className={`text-right text-sm font-medium ${
                        assignedName ? "text-[var(--cf-ink)]" : "text-[var(--cf-warning-text)]"
                      }`}
                    >
                      {assignedName ?? "Chưa phân công"}
                    </dd>
                  </div>
                );
              })}
            </dl>

            <div className="mt-4 border-t border-[var(--cf-border)] pt-3.5">
              <Link
                className="inline-flex items-center gap-2 text-sm font-semibold text-[var(--cf-brand-text)] hover:underline"
                href={`/projects/${finance.project.id}?tab=files`}
              >
                <FileText size={15} aria-hidden="true" />
                <span>Tài liệu project ({finance.files.length})</span>
              </Link>
              <p className="mt-1 text-xs text-[var(--cf-ink-muted)]">
                Chứng từ đã lưu được dùng cho báo giá, IC và hồ sơ chi.
              </p>
            </div>
          </SectionCard>
        </aside>
      </div>
    </div>
  );
}
