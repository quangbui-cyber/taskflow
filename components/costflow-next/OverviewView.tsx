"use client";

import { useMemo } from "react";
import { ArrowRight } from "lucide-react";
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

  // Pending items assigned to current user
  const myPending = useMemo(
    () =>
      requests.filter(
        r => r.state === "SUBMITTED" && r.steps[r.currentStep]?.assigneeId === user.id,
      ),
    [requests, user.id],
  );
  const myPendingIds = useMemo(() => new Set(myPending.map(r => r.id)), [myPending]);

  // Recent activity — exclude items already displayed in "Việc cần làm ngay" so nothing repeats!
  const recentRequests = useMemo(
    () => requests.filter(r => !myPendingIds.has(r.id)).slice(0, 5),
    [requests, myPendingIds],
  );

  const hasActionItems = myPending.length > 0 || missingEvidenceCount > 0 || !effectiveRev;

  return (
    <div className="space-y-10">
      {/* 1. Single Financial Story: 3 calm numbers + 1 thin bar */}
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
              {data.quotations?.length ? `BG-${String(data.quotations.at(-1)?.number ?? 1).padStart(2, "0")}` : "Chưa lập báo giá"}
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
              {marginPct ? `Lãi dự kiến ${marginPct}%` : "Chưa có dự toán"}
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
            Xem quyết toán <ArrowRight size={12} aria-hidden="true" />
          </button>
        </div>
      </section>

      {/* 2. Action Queue — ONLY what needs attention right now (zero duplication) */}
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
                      {KIND_LABELS[req.kind] ?? req.kind} · {usersMap.get(req.creatorId) ?? "—"}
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
                    Bổ sung chứng từ cho {missingEvidenceCount} khoản thực chi
                  </div>
                  <div className="text-xs text-[#6b7280] mt-0.5">
                    Cần đủ hóa đơn / UNC trước khi gửi duyệt bảng thực chi
                  </div>
                </div>
                <span className="text-xs font-medium text-[#4b5563] inline-flex items-center gap-1 shrink-0">
                  Mở bảng chi <ArrowRight size={12} aria-hidden="true" />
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
                  <div className="text-sm font-medium text-[#111827]">Lập dự toán nội bộ (IC)</div>
                  <div className="text-xs text-[#6b7280] mt-0.5">
                    Cần duyệt dự toán chi trước khi tạm ứng hoặc thanh toán nhà cung cấp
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
                      {KIND_LABELS[req.kind] ?? req.kind} · {usersMap.get(req.creatorId) ?? "—"}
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
