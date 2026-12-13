"use client";

import dynamic from "next/dynamic";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ChevronDown, GitCompare, Plus, Send, Table2 } from "lucide-react";
import type { Finance, Request } from "@/components/CostFlowPanel";
import type { ActualCostReadLine } from "@/lib/costflow/actualCostReadModel";
import { ordinaryApprovalSteps } from "@/lib/costflow/approvalChain";
import { KIND_LABELS, STATE_LABELS, STATE_TONES } from "@/lib/costflow/labels";
import { displayMoney } from "@/lib/costflow/money";
import { exactMoney, shortMoney, toneClass } from "./format";

const RequestInspectionModal = dynamic(
  () => import("@/components/ApprovalRequestsPanel").then(mod => mod.RequestInspectionModal),
);
const ExpenseRequestModal = dynamic(() => import("@/components/ExpenseRequestModal"));
const ActualCostControlCenter = dynamic(
  () => import("@/components/costflow/actual-cost/ActualCostControlCenter"),
);
const ActualCostDetailDrawer = dynamic(
  () => import("@/components/costflow/actual-cost/ActualCostDetailDrawer"),
);
const ActualCostPreflightModal = dynamic(
  () => import("@/components/costflow/actual-cost/ActualCostPreflightModal"),
);
const ActualCostSheetView = dynamic(
  () => import("@/components/costflow/actual-cost/ActualCostSheetView"),
);

export type SpendingMode = "requests" | "ac";
type ReqFilter = "ALL" | "MY_ACTION" | "APPROVED";
type AcDeepView = null | "control-center" | "full-sheet";

type Props = {
  finance: Finance;
  user: { id: string; role: string };
  mode: SpendingMode;
  onModeChange: (mode: SpendingMode) => void;
  canCreate: boolean;
  createRequestOpen: boolean;
  onCreateRequestOpenChange: (open: boolean) => void;
  inspectedRequestId: string | null;
  onInspectedRequestIdChange: (id: string | null) => void;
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

export default function SpendingView({
  finance,
  user,
  mode,
  onModeChange,
  canCreate,
  createRequestOpen,
  onCreateRequestOpenChange,
  inspectedRequestId,
  onInspectedRequestIdChange,
}: Props) {
  const [reqFilter, setReqFilter] = useState<ReqFilter>("ALL");
  const [acDeepView, setAcDeepView] = useState<AcDeepView>(null);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [selectedLine, setSelectedLine] = useState<ActualCostReadLine | null>(null);
  const [preflightOpen, setPreflightOpen] = useState(false);

  const toolsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!toolsOpen) return;
    const onDown = (e: MouseEvent) => {
      if (toolsRef.current && !toolsRef.current.contains(e.target as Node)) setToolsOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [toolsOpen]);

  const usersMap = useMemo(() => new Map(finance.users.map(u => [u.id, u.name])), [finance.users]);
  const suppliersMap = useMemo(
    () => new Map((finance.suppliers ?? []).map(s => [s.id, s.version.legalName])),
    [finance.suppliers],
  );
  const resolveRecipient = (key: string) => {
    if (!key) return "Chưa gắn NCC / người nhận";
    if (key.startsWith("USER:")) return usersMap.get(key.slice(5)) ?? "Nhân sự nội bộ";
    if (key.startsWith("SUPPLIER:") || key.startsWith("VENDOR:")) {
      const id = key.split(":")[1] ?? "";
      return suppliersMap.get(id) ?? "Nhà cung cấp";
    }
    return usersMap.get(key) ?? suppliersMap.get(key) ?? key;
  };

  const myActionCount = useMemo(
    () =>
      finance.requests.filter(
        r => r.state === "SUBMITTED" && r.steps[r.currentStep]?.assigneeId === user.id,
      ).length,
    [finance.requests, user.id],
  );

  const filteredRequests = useMemo(() => {
    return finance.requests.filter(r => {
      if (reqFilter === "MY_ACTION") {
        return r.state === "SUBMITTED" && r.steps[r.currentStep]?.assigneeId === user.id;
      }
      if (reqFilter === "APPROVED") return r.state === "APPROVED";
      return true;
    });
  }, [finance.requests, reqFilter, user.id]);

  const inspectedRequest = useMemo(
    () => finance.requests.find(r => r.id === inspectedRequestId) ?? null,
    [finance.requests, inspectedRequestId],
  );

  const defaultSteps = useMemo(() => {
    const creator = finance.users.find(u => u.id === user.id);
    return ordinaryApprovalSteps({
      directManagerId: creator?.managerId ?? finance.data.config.managerId ?? "",
      accountantId: finance.data.config.accountantId,
      ceoId: finance.data.config.ceoId,
    });
  }, [finance.data.config, finance.users, user.id]);

  // Actual Cost (AC) data
  const actualCosts = finance.actualCosts;
  const acLines = useMemo(() => actualCosts?.lines ?? [], [actualCosts?.lines]);
  const sheet = actualCosts?.sheet;
  const canEditAc = Boolean(canCreate && !finance.data.closed);
  const canReviewAc = Boolean(
    !finance.data.closed &&
      (sheet?.canSubmit || sheet?.canDecide || ["ADMIN", "ACCOUNT", "ACCOUNTANT", "CEO"].includes(user.role)),
  );

  const missingEvidenceCount = useMemo(
    () =>
      acLines.filter(
        l => l.missingEvidenceWarnings.length > 0 || l.evidence.length === 0,
      ).length,
    [acLines],
  );

  const acTotalNet = Number(sheet?.totalNet ?? finance.customerAccounting.margin.incurredNet ?? 0);

  return (
    <div>
      {/* Top 2-way switch + contextual Tools dropdown */}
      <div className="cfn-switch-bar">
        <div className="cfn-switch" role="tablist" aria-label="Chi phí và Duyệt">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "requests"}
            onClick={() => {
              onModeChange("requests");
              setAcDeepView(null);
            }}
            className={`cfn-switch-btn ${mode === "requests" ? "is-active" : ""}`}
          >
            ĐNTU · ĐNTT · ĐNHTU ({finance.requests.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "ac"}
            onClick={() => {
              onModeChange("ac");
              setAcDeepView(null);
            }}
            className={`cfn-switch-btn ${mode === "ac" ? "is-active" : ""}`}
          >
            Thực chi AC ({acLines.length})
          </button>
        </div>

        {mode === "ac" && (
          <div className="relative" ref={toolsRef}>
            <button
              type="button"
              onClick={() => setToolsOpen(o => !o)}
              className="cfn-btn-secondary"
              aria-expanded={toolsOpen}
              aria-haspopup="menu"
            >
              Công cụ
              <ChevronDown size={13} aria-hidden="true" />
            </button>

            {toolsOpen && (
              <div className="cfn-menu" role="menu">
                {canEditAc && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setToolsOpen(false);
                      setSelectedLine(null);
                      setDrawerOpen(true);
                    }}
                    className="cfn-menu-item"
                  >
                    <Plus size={14} className="text-[#6b7280]" aria-hidden="true" />
                    Thêm khoản thực chi
                  </button>
                )}
                {canReviewAc && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setToolsOpen(false);
                      setPreflightOpen(true);
                    }}
                    className="cfn-menu-item"
                  >
                    <Send size={14} className="text-[#6b7280]" aria-hidden="true" />
                    Kiểm tra & gửi duyệt AC
                  </button>
                )}
                <div className="cfn-menu-sep" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setToolsOpen(false);
                    setAcDeepView("control-center");
                  }}
                  className="cfn-menu-item"
                >
                  <GitCompare size={14} className="text-[#6b7280]" aria-hidden="true" />
                  Đối chiếu IC – AC
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setToolsOpen(false);
                    setAcDeepView("full-sheet");
                  }}
                  className="cfn-menu-item"
                >
                  <Table2 size={14} className="text-[#6b7280]" aria-hidden="true" />
                  Bảng chi tiết đầy đủ (12 cột)
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* MODE A: APPROVAL REQUESTS */}
      {mode === "requests" && (
        <>
          <div className="flex items-center gap-5 border-b border-[#eceef2] pb-3 mb-2 text-xs">
            {(
              [
                { id: "ALL", label: `Tất cả (${finance.requests.length})` },
                { id: "MY_ACTION", label: `Chờ tôi duyệt (${myActionCount})` },
                { id: "APPROVED", label: "Đã duyệt" },
              ] as const
            ).map(f => (
              <button
                key={f.id}
                type="button"
                onClick={() => setReqFilter(f.id)}
                className={
                  reqFilter === f.id
                    ? "font-semibold text-[#111827]"
                    : "text-[#9ca3af] hover:text-[#4b5563]"
                }
              >
                {f.label}
              </button>
            ))}
          </div>

          {filteredRequests.length === 0 ? (
            <div className="cfn-empty">Không có hồ sơ nào trong mục này.</div>
          ) : (
            <div className="cfn-list">
              {filteredRequests.map(req => {
                const amt = requestAmount(req, finance.paymentDossiers);
                return (
                  <div
                    key={req.id}
                    onClick={() => onInspectedRequestIdChange(req.id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={e => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onInspectedRequestIdChange(req.id);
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
                      <span className="text-sm font-medium tabular-nums text-[#111827]" title={amt ? exactMoney(amt) : undefined}>
                        {amt ? displayMoney(amt) : "—"}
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
        </>
      )}

      {/* MODE B: ACTUAL COST (AC) */}
      {mode === "ac" && (
        <>
          {acDeepView ? (
            <div className="space-y-4">
              <button
                type="button"
                onClick={() => setAcDeepView(null)}
                className="cfn-btn-ghost text-xs"
              >
                <ArrowLeft size={13} aria-hidden="true" />
                Quay lại danh sách gọn
              </button>

              <div className="cfn-flat-host">
                {acDeepView === "control-center" && actualCosts && (
                  <ActualCostControlCenter center={actualCosts.controlCenter} />
                )}
                {acDeepView === "full-sheet" && (
                  <ActualCostSheetView
                    finance={finance}
                    onSelectLine={line => {
                      setSelectedLine(line);
                      setDrawerOpen(true);
                    }}
                    onAddNew={() => {
                      setSelectedLine(null);
                      setDrawerOpen(true);
                    }}
                    canEdit={canEditAc}
                    canReview={canReviewAc}
                    currentUserId={user.id}
                  />
                )}
              </div>
            </div>
          ) : (
            <>
              <div className="cfn-summary-line">
                <span>
                  Tổng thực chi (Net):{" "}
                  <strong title={exactMoney(acTotalNet)}>{shortMoney(acTotalNet)}</strong>
                </span>
                <span>
                  Chứng từ:{" "}
                  <strong className={missingEvidenceCount > 0 ? "text-[#d97706]" : "text-[#059669]"}>
                    {missingEvidenceCount > 0
                      ? `Thiếu ${missingEvidenceCount} khoản`
                      : `Đủ ${acLines.length}/${acLines.length}`}
                  </strong>
                </span>
                <span className="text-xs text-[#9ca3af]">
                  Op chốt chi phí ≤ 3 ngày · Acc lập AC trình Quản lý trực tiếp duyệt
                </span>
              </div>

              {acLines.length === 0 ? (
                <div className="cfn-empty">Chưa ghi nhận khoản thực chi nào.</div>
              ) : (
                <div className="cfn-table-wrap">
                  <table className="cfn-table">
                    <thead>
                      <tr>
                        <th>Khoản chi & NCC</th>
                        <th className="cfn-num">Thực chi (Net)</th>
                        <th>Chứng từ</th>
                        <th className="cfn-num">Trạng thái</th>
                      </tr>
                    </thead>
                    <tbody>
                      {acLines.map(line => {
                        const missingEv =
                          line.missingEvidenceWarnings.length > 0 || line.evidence.length === 0;
                        const netAmount = line.cost?.net ?? line.amount;

                        return (
                          <tr
                            key={line.id}
                            className="is-interactive"
                            onClick={() => {
                              setSelectedLine(line);
                              setDrawerOpen(true);
                            }}
                          >
                            <td>
                              <div className="font-medium text-[#111827]">{line.description}</div>
                              <div className="text-xs text-[#9ca3af] mt-0.5">
                                {resolveRecipient(line.recipientKey)}
                              </div>
                            </td>
                            <td className="cfn-num font-medium">
                              {displayMoney(netAmount)}
                            </td>
                            <td>
                              <span className={`cfn-status ${missingEv ? "is-warn" : "is-ok"}`}>
                                {missingEv
                                  ? `Thiếu CT (${line.evidence.length})`
                                  : `Đủ (${line.evidence.length})`}
                              </span>
                            </td>
                            <td className="cfn-num">
                              <span className={`cfn-status ${line.reviewState === "approved" ? "is-ok" : "is-info"}`}>
                                {line.reviewState === "approved" ? "Đã duyệt" : "Đang cập nhật"}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </>
      )}

      {/* Modals & Drawers */}
      {inspectedRequest && (
        <RequestInspectionModal
          open={true}
          finance={finance}
          request={inspectedRequest}
          user={user}
          usersMap={usersMap}
          projectedSteps={inspectedRequest.steps.length ? inspectedRequest.steps : defaultSteps}
          onClose={() => onInspectedRequestIdChange(null)}
        />
      )}

      {canCreate && createRequestOpen && (
        <ExpenseRequestModal
          open={createRequestOpen}
          onClose={() => onCreateRequestOpenChange(false)}
          finance={finance}
          user={user}
          canCreate={canCreate}
        />
      )}

      {drawerOpen && (
        <ActualCostDetailDrawer
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          finance={finance}
          line={selectedLine}
          canEdit={canEditAc}
          canReview={canReviewAc}
          currentUserId={user.id}
        />
      )}

      {preflightOpen && (
        <ActualCostPreflightModal
          open={preflightOpen}
          onClose={() => setPreflightOpen(false)}
          finance={finance}
        />
      )}
    </div>
  );
}
