"use client";

import { useMemo } from "react";
import { ArrowRight, Check } from "lucide-react";
import type { Finance, Request } from "@/components/CostFlowPanel";
import { completeIcLines } from "@/lib/costflow/budgetDraft";
import { KIND_LABELS, STATE_LABELS, STATE_TONES } from "@/lib/costflow/labels";
import { totals } from "@/lib/costflow/money";
import { exactMoney, shortMoney, toneClass } from "./format";

type NavTarget =
  | { tab: "plan"; sub?: "quotation" | "ic" }
  | { tab: "spending"; sub?: "requests" | "ac" }
  | { tab: "close"; sub?: "settlement" | "acceptance" | "liquidation" };

type Props = {
  finance: Finance;
  user: { id: string; role: string };
  onNavigate: (target: NavTarget) => void;
  onInspectRequest: (requestId: string) => void;
};

const SOP_KIND_SHORT: Record<string, string> = {
  ADVANCE: "ĐNTU",
  VENDOR_PAYMENT: "ĐNTT",
  EXPENSE_CLAIM: "ĐNHTU / Hoàn ứng",
  ADVANCE_SETTLEMENT: "ĐNHTU",
  IC_APPROVAL: "Dự toán IC",
  ACTUAL_COST_APPROVAL: "Duyệt AC",
  SETTLEMENT_APPROVAL: "Quyết toán",
};

function requestAmount(req: Request, dossiers?: Finance["paymentDossiers"]): string | null {
  if (req.kind === "ACTUAL_COST_APPROVAL" && req.payload.totalGross) return String(req.payload.totalGross);
  if (req.payload.amount) return String(req.payload.amount);
  const dossier = dossiers?.find(d => d.requestId === req.id);
  if (dossier?.totalAmount && /^\d+$/.test(dossier.totalAmount)) return dossier.totalAmount;
  if (dossier?.lines.length) {
    const sum = dossier.lines.reduce((acc, l) => acc + (parseFloat(l.amount) || 0), 0);
    return sum > 0 ? String(Math.round(sum)) : null;
  }
  return null;
}

export default function OverviewView({ finance, user, onNavigate, onInspectRequest }: Props) {
  const { data, requests, users, actualCosts, customerAccounting } = finance;
  const usersMap = useMemo(() => new Map(users.map(u => [u.id, u.name])), [users]);

  const hasQuotation = (data.quotations?.length ?? 0) > 0;
  const effectiveRev = data.revisions.find(r => r.effective);
  const effectiveIcTotals = effectiveRev
    ? totals(completeIcLines(effectiveRev.lines).map(l => l.cost))
    : null;
  const revenueNet = Number(customerAccounting.margin.revenueNet ?? 0);
  const icNet = Number(effectiveIcTotals?.net ?? 0);
  const actualNet = Number(actualCosts?.sheet?.totalNet ?? customerAccounting.margin.incurredNet ?? 0);
  const cashOut = finance.cash
    .filter(c => c.direction === "OUT")
    .reduce((acc, c) => acc + Number(c.amount ?? 0), 0);
  const cashIn = Number(customerAccounting.receivable.collectedGross ?? 0);

  const marginPct = revenueNet > 0 ? (((revenueNet - icNet) / revenueNet) * 100).toFixed(1).replace(".", ",") : null;
  const spendRatio = icNet > 0 ? Math.round((actualNet / icNet) * 100) : 0;

  const acLines = actualCosts?.lines ?? [];
  const missingEvidenceCount = acLines.filter(
    l => l.missingEvidenceWarnings.length > 0 || l.evidence.length === 0,
  ).length;
  const hasLiquidation = Boolean(customerAccounting.currentLiquidation?.evidence?.id);
  const arOutstanding = Number(customerAccounting.receivable.outstandingGross ?? 0);

  // Pending items assigned to current user
  const myPending = useMemo(
    () =>
      requests.filter(
        r => r.state === "SUBMITTED" && r.steps[r.currentStep]?.assigneeId === user.id,
      ),
    [requests, user.id],
  );
  const myPendingIds = useMemo(() => new Set(myPending.map(r => r.id)), [myPending]);

  // Recent activity — exclude items already displayed in "Cần xử lý ngay" so nothing repeats
  const recentRequests = useMemo(
    () => requests.filter(r => !myPendingIds.has(r.id)).slice(0, 5),
    [requests, myPendingIds],
  );

  // 4-stage MyCreative Team Account SOP status
  const stage1Done = hasQuotation;
  const stage2Done = Boolean(effectiveRev);
  const stage3Done = acLines.length > 0 && missingEvidenceCount === 0 && hasLiquidation;
  const stage4Done = Boolean(data.closed);

  const sopStages: {
    id: string;
    label: string;
    done: boolean;
    current: boolean;
    target: NavTarget;
  }[] = [
    {
      id: "pitching",
      label: "Pitching & Báo giá",
      done: stage1Done,
      current: !stage1Done,
      target: { tab: "plan", sub: "quotation" },
    },
    {
      id: "win",
      label: "Win Job & IC / ĐNTU",
      done: stage2Done,
      current: stage1Done && !stage2Done,
      target: { tab: "plan", sub: "ic" },
    },
    {
      id: "ac",
      label: "Nghiệm thu & AC",
      done: stage3Done,
      current: stage1Done && stage2Done && !stage3Done,
      target: { tab: "spending", sub: "ac" },
    },
    {
      id: "close",
      label: "Thanh lý & Close Job",
      done: stage4Done,
      current: stage1Done && stage2Done && stage3Done && !stage4Done,
      target: { tab: "close", sub: "settlement" },
    },
  ];

  const needsLiquidationAction =
    !data.closed && Boolean(effectiveRev) && !hasLiquidation && arOutstanding > 0;
  const hasActionItems =
    myPending.length > 0 || missingEvidenceCount > 0 || !effectiveRev || needsLiquidationAction;

  return (
    <div className="space-y-10">
      {/* 1. Single Financial Story: 3 calm numbers + 1 thin bar + 1-line SOP rail */}
      <section className="cfn-hero" aria-label="Tóm tắt tài chính dự án">
        <div className="cfn-hero-grid">
          <button
            type="button"
            onClick={() => onNavigate({ tab: "plan", sub: "quotation" })}
            className="cfn-hero-stat text-left hover:opacity-80 transition-opacity"
          >
            <span className="cfn-hero-label">Báo giá (Net)</span>
            <span className="cfn-hero-value" title={exactMoney(revenueNet)}>
              {shortMoney(revenueNet)}
            </span>
            <span className="cfn-hero-note">
              {data.quotations?.length
                ? `BG-${String(data.quotations.at(-1)?.number ?? 1).padStart(2, "0")}`
                : "Chưa lập báo giá"}
            </span>
          </button>

          <button
            type="button"
            onClick={() => onNavigate({ tab: "plan", sub: "ic" })}
            className="cfn-hero-stat text-left hover:opacity-80 transition-opacity"
          >
            <span className="cfn-hero-label">Dự toán chi (IC)</span>
            <span className="cfn-hero-value" title={exactMoney(icNet)}>
              {shortMoney(icNet)}
            </span>
            <span className="cfn-hero-note">
              {marginPct ? `Lãi dự kiến ${marginPct}%` : "Chưa duyệt IC"}
            </span>
          </button>

          <button
            type="button"
            onClick={() => onNavigate({ tab: "spending", sub: "ac" })}
            className="cfn-hero-stat text-left hover:opacity-80 transition-opacity"
          >
            <span className="cfn-hero-label">Đã thực chi (AC)</span>
            <span className="cfn-hero-value" title={exactMoney(actualNet)}>
              {shortMoney(actualNet)}
            </span>
            <span className="cfn-hero-note">
              {icNet > 0 ? `${spendRatio}% dự toán` : `${acLines.length} khoản chi`}
            </span>
          </button>
        </div>

        <div className="cfn-progress-track" aria-hidden="true">
          <div
            className={`cfn-progress-fill ${
              spendRatio > 100 ? "is-danger" : spendRatio > 85 ? "is-warn" : ""
            }`}
            style={{ width: `${Math.min(100, Math.max(0, spendRatio))}%` }}
          />
        </div>

        <div className="cfn-hero-foot">
          <span title={`Thực chi tiền mặt: ${exactMoney(cashOut)} · Thu khách: ${exactMoney(cashIn)}`}>
            Đã giải ngân {shortMoney(cashOut)} · Đã thu khách {shortMoney(cashIn)}
          </span>
          <button
            type="button"
            onClick={() => onNavigate({ tab: "close", sub: "settlement" })}
            className="text-xs font-medium text-[#4b5563] hover:text-[#111827] inline-flex items-center gap-1"
          >
            Close Job & Quyết toán <ArrowRight size={12} aria-hidden="true" />
          </button>
        </div>

        {/* Quiet 1-line Team Account SOP progression */}
        <div className="cfn-sop-rail" aria-label="Tiến trình quy trình dự án">
          {sopStages.map((stage, idx) => (
            <span key={stage.id} className="inline-flex items-center gap-2">
              {idx > 0 && <span className="cfn-sop-sep" aria-hidden="true">›</span>}
              <button
                type="button"
                onClick={() => onNavigate(stage.target)}
                className={`cfn-sop-step ${
                  stage.done ? "is-done" : stage.current ? "is-current" : ""
                }`}
              >
                {stage.done ? (
                  <Check size={12} aria-hidden="true" />
                ) : (
                  <span
                    className={`inline-block w-1.5 h-1.5 rounded-full ${
                      stage.current ? "bg-[#111827]" : "bg-[#d1d5db]"
                    }`}
                    aria-hidden="true"
                  />
                )}
                {stage.label}
              </button>
            </span>
          ))}
        </div>
      </section>

      {/* 2. Action Queue — ONLY what needs attention right now, with quiet SLA cues */}
      {hasActionItems && (
        <section aria-label="Việc cần làm ngay">
          <div className="cfn-section-head">
            <h2 className="cfn-section-title">Cần xử lý ngay</h2>
          </div>

          <div className="cfn-list">
            {myPending.map(req => {
              const amt = requestAmount(req, finance.paymentDossiers);
              return (
                <div
                  key={req.id}
                  onClick={() => onInspectRequest(req.id)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={e => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onInspectRequest(req.id);
                    }
                  }}
                  className="cfn-list-row is-interactive"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-[#111827] truncate">{req.title}</div>
                    <div className="text-xs text-[#6b7280] mt-0.5">
                      {SOP_KIND_SHORT[req.kind] ?? KIND_LABELS[req.kind] ?? req.kind} · {usersMap.get(req.creatorId) ?? "—"}
                    </div>
                  </div>
                  <div className="flex items-center gap-4 shrink-0">
                    {amt && (
                      <span className="text-sm font-semibold tabular-nums text-[#111827]" title={exactMoney(amt)}>
                        {shortMoney(amt)}
                      </span>
                    )}
                    <span className="cfn-btn-secondary text-xs">Xem & duyệt</span>
                  </div>
                </div>
              );
            })}

            {missingEvidenceCount > 0 && (
              <div
                onClick={() => onNavigate({ tab: "spending", sub: "ac" })}
                role="button"
                tabIndex={0}
                onKeyDown={e => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onNavigate({ tab: "spending", sub: "ac" });
                  }
                }}
                className="cfn-list-row is-interactive"
              >
                <div className="min-w-0">
                  <div className="text-sm font-medium text-[#111827]">
                    Hoàn thiện AC & chứng từ ({missingEvidenceCount} khoản)
                  </div>
                  <div className="text-xs text-[#6b7280] mt-0.5">
                    Op gửi chi phí ≤ 3 ngày sau event · Acc lập AC trình Quản lý trực tiếp duyệt
                  </div>
                </div>
                <span className="text-xs font-medium text-[#4b5563] inline-flex items-center gap-1 shrink-0">
                  Mở bảng AC <ArrowRight size={12} aria-hidden="true" />
                </span>
              </div>
            )}

            {needsLiquidationAction && (
              <div
                onClick={() => onNavigate({ tab: "close", sub: "liquidation" })}
                role="button"
                tabIndex={0}
                onKeyDown={e => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onNavigate({ tab: "close", sub: "liquidation" });
                  }
                }}
                className="cfn-list-row is-interactive"
              >
                <div className="min-w-0">
                  <div className="text-sm font-medium text-[#111827]">
                    Gửi Nghiệm thu & Thanh lý HĐ với khách hàng
                  </div>
                  <div className="text-xs text-[#6b7280] mt-0.5">
                    SLA: Nghiệm thu ≤ 2 ngày · Thanh lý ≤ 7 ngày · Close Job ≤ 30 ngày sau event
                  </div>
                </div>
                <span className="text-xs font-medium text-[#4b5563] inline-flex items-center gap-1 shrink-0">
                  Mở thanh lý <ArrowRight size={12} aria-hidden="true" />
                </span>
              </div>
            )}

            {!effectiveRev && (
              <div
                onClick={() => onNavigate({ tab: "plan", sub: "ic" })}
                role="button"
                tabIndex={0}
                onKeyDown={e => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onNavigate({ tab: "plan", sub: "ic" });
                  }
                }}
                className="cfn-list-row is-interactive"
              >
                <div className="min-w-0">
                  <div className="text-sm font-medium text-[#111827]">Trình duyệt dự toán nội bộ (IC)</div>
                  <div className="text-xs text-[#6b7280] mt-0.5">
                    SLA: Duyệt IC & làm ĐNTU trễ nhất 1 tuần trước chương trình
                  </div>
                </div>
                <span className="text-xs font-medium text-[#4b5563] inline-flex items-center gap-1 shrink-0">
                  Lập dự toán <ArrowRight size={12} aria-hidden="true" />
                </span>
              </div>
            )}
          </div>
        </section>
      )}

      {/* 3. Recent Activity — clean 1-line rows, no duplicates */}
      <section aria-label="Hoạt động gần đây">
        <div className="cfn-section-head">
          <h2 className="cfn-section-title">Hoạt động gần đây</h2>
          {requests.length > 0 && (
            <button
              type="button"
              onClick={() => onNavigate({ tab: "spending", sub: "requests" })}
              className="text-xs font-medium text-[#6b7280] hover:text-[#111827] inline-flex items-center gap-1"
            >
              Tất cả ({requests.length}) <ArrowRight size={12} aria-hidden="true" />
            </button>
          )}
        </div>

        {recentRequests.length === 0 ? (
          <div className="cfn-empty">
            {myPending.length > 0
              ? "Không có hồ sơ nào khác ngoài mục cần duyệt ở trên."
              : "Chưa có hồ sơ tài chính nào được tạo."}
          </div>
        ) : (
          <div className="cfn-list">
            {recentRequests.map(req => {
              const amt = requestAmount(req, finance.paymentDossiers);
              return (
                <div
                  key={req.id}
                  onClick={() => onInspectRequest(req.id)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={e => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onInspectRequest(req.id);
                    }
                  }}
                  className="cfn-list-row is-interactive"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-[#111827] truncate">{req.title}</div>
                    <div className="text-xs text-[#9ca3af] mt-0.5">
                      {SOP_KIND_SHORT[req.kind] ?? KIND_LABELS[req.kind] ?? req.kind} · {usersMap.get(req.creatorId) ?? "—"}
                    </div>
                  </div>
                  <div className="flex items-center gap-5 shrink-0">
                    <span className="text-sm tabular-nums text-[#374151]" title={amt ? exactMoney(amt) : undefined}>
                      {amt ? shortMoney(amt) : "—"}
                    </span>
                    <span className={`cfn-status ${toneClass(STATE_TONES[req.state])}`}>
                      {STATE_LABELS[req.state] ?? req.state}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
