"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Building2,
  CalendarClock,
  ChevronDown,
  ExternalLink,
  Eye,
  GitCompare,
  Pencil,
  Plus,
  Printer,
} from "lucide-react";
import type { Finance } from "@/components/CostFlowPanel";
import CustomerQuotationView from "@/components/CustomerQuotationView";
import EditIcLineModal from "@/components/EditIcLineModal";
import ExcelIntakeDialog from "@/components/ExcelIntakeDialog";
import IcRevisionDiff, { IcQuotationUpdates } from "@/components/IcRevisionDiff";
import InternalCostVendorView from "@/components/InternalCostVendorView";
import VendorPaymentScheduleTable from "@/components/VendorPaymentScheduleTable";
import { Dialog } from "@/components/ui/Dialog";
import { completeIcLines } from "@/lib/costflow/budgetDraft";
import { matchIcLineToQuotation } from "@/lib/costflow/budgetQuotation";
import { calculateMargin, displayMoney, totals } from "@/lib/costflow/money";
import { projectQuotation } from "@/lib/costflow/quotationProjection";
import type { IcLine, IcRevision, Quotation } from "@/lib/costflow/types";
import { exactMoney, shortMoney } from "./format";

export type PlanMode = "quotation" | "ic";
type SecondaryPanel = null | "vendors" | "schedule" | "revisions";

type Props = {
  finance: Finance;
  userId: string;
  mode: PlanMode;
  onModeChange: (mode: PlanMode) => void;
  initialRevisionId?: string;
  onRevisionChange?: (revisionId: string) => void;
  canCreate: boolean;
  working?: IcRevision;
  worksheetHref: (revision?: IcRevision) => string;
  createQuotationOpen: boolean;
  onCreateQuotationOpenChange: (open: boolean) => void;
  onOpenAdvance: (params: {
    kind: "ADVANCE" | "VENDOR_PAYMENT";
    recipientKey: string;
    amount: string;
    title: string;
    scheduleMilestoneId?: string;
  }) => void;
};

export default function PlanView({
  finance,
  userId,
  mode,
  onModeChange,
  initialRevisionId,
  onRevisionChange,
  canCreate,
  working,
  worksheetHref,
  createQuotationOpen,
  onCreateQuotationOpenChange,
  onOpenAdvance,
}: Props) {
  const quotations = useMemo(() => finance.data.quotations ?? [], [finance.data.quotations]);
  const revisions = finance.data.revisions;

  const [selectedQuotationId, setSelectedQuotationId] = useState<string>(
    () => quotations.at(-1)?.id ?? "",
  );
  const [selectedRevisionId, setSelectedRevisionId] = useState<string>(
    () =>
      (initialRevisionId && revisions.some(r => r.id === initialRevisionId)
        ? initialRevisionId
        : undefined) ??
      working?.id ??
      revisions.find(r => r.effective)?.id ??
      revisions.at(-1)?.id ??
      "",
  );
  const [secondaryPanel, setSecondaryPanel] = useState<SecondaryPanel>(null);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [previewQuotation, setPreviewQuotation] = useState<Quotation | null>(null);
  const [editingLine, setEditingLine] = useState<IcLine | null>(null);
  const [editModalOpen, setEditModalOpen] = useState(false);

  const toolsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!toolsOpen) return;
    const onDown = (e: MouseEvent) => {
      if (toolsRef.current && !toolsRef.current.contains(e.target as Node)) setToolsOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [toolsOpen]);

  const activeQuotation =
    quotations.find(q => q.id === selectedQuotationId) ?? quotations.at(-1) ?? null;
  const quotationProjection = useMemo(
    () => (activeQuotation ? projectQuotation(activeQuotation) : null),
    [activeQuotation],
  );
  const quotationRows = useMemo(
    () => (quotationProjection?.rows ?? []).filter(r => r.role !== "GROUP"),
    [quotationProjection],
  );

  const activeRevision =
    revisions.find(r => r.id === selectedRevisionId) ??
    working ??
    revisions.find(r => r.effective) ??
    revisions.at(-1) ??
    null;

  const visibleRequest = activeRevision
    ? finance.requests.find(r => r.id === activeRevision.requestId)
    : undefined;
  const isEditableDraft =
    !!activeRevision &&
    !activeRevision.effective &&
    (!visibleRequest || (visibleRequest.state === "DRAFT" && visibleRequest.creatorId === userId));

  const icLines = useMemo(() => activeRevision?.lines ?? [], [activeRevision]);
  const icCalculated = useMemo(() => {
    if (!activeRevision) return null;
    const complete = completeIcLines(activeRevision.lines);
    return complete.length > 0 ? totals(complete.map(l => l.cost)) : null;
  }, [activeRevision]);

  const revenueNet = Number(finance.customerAccounting.margin.revenueNet ?? 0);
  const icNet = Number(icCalculated?.net ?? 0);
  const overallMargin =
    revenueNet > 0 ? (((revenueNet - icNet) / revenueNet) * 100).toFixed(1).replace(".", ",") : null;

  const vendors = useMemo(() => {
    const merged = new Map(
      (finance.data.beneficiaries ?? []).map(b => [b.id, { id: b.id, name: b.name }]),
    );
    for (const s of finance.suppliers ?? []) {
      merged.set(s.id, { id: s.id, name: s.version.legalName });
    }
    return [...merged.values()];
  }, [finance.data.beneficiaries, finance.suppliers]);
  const vendorsMap = useMemo(
    () => new Map(vendors.map(v => [v.id, v.name])),
    [vendors],
  );

  return (
    <div>
      {/* Top 2-way switch + 1 quiet "Công cụ ▾" dropdown */}
      <div className="cfn-switch-bar">
        <div className="cfn-switch" role="tablist" aria-label="Báo giá và Dự toán">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "quotation"}
            onClick={() => {
              onModeChange("quotation");
              setSecondaryPanel(null);
            }}
            className={`cfn-switch-btn ${mode === "quotation" ? "is-active" : ""}`}
          >
            Báo giá khách
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "ic"}
            onClick={() => {
              onModeChange("ic");
              setSecondaryPanel(null);
            }}
            className={`cfn-switch-btn ${mode === "ic" ? "is-active" : ""}`}
          >
            Dự toán nội bộ (IC)
          </button>
        </div>

        <div className="flex items-center gap-2">
          {/* Version selector ONLY when > 1 version exists */}
          {mode === "quotation" && quotations.length > 1 && (
            <select
              aria-label="Chọn phiên bản báo giá"
              value={activeQuotation?.id ?? ""}
              onChange={e => setSelectedQuotationId(e.target.value)}
              className="h-8 rounded-lg border border-[#e5e7eb] bg-white px-2.5 text-xs text-[#374151]"
            >
              {quotations.map(q => (
                <option key={q.id} value={q.id}>
                  BG-{String(q.number).padStart(2, "0")}
                </option>
              ))}
            </select>
          )}

          {mode === "ic" && revisions.length > 1 && (
            <select
              aria-label="Chọn phiên bản dự toán"
              value={activeRevision?.id ?? ""}
              onChange={e => {
                setSelectedRevisionId(e.target.value);
                onRevisionChange?.(e.target.value);
              }}
              className="h-8 rounded-lg border border-[#e5e7eb] bg-white px-2.5 text-xs text-[#374151]"
            >
              {revisions.map(r => (
                <option key={r.id} value={r.id}>
                  IC-R{r.number} {r.effective ? "(Hiệu lực)" : ""}
                </option>
              ))}
            </select>
          )}

          {/* Direct primary edit actions — no longer buried inside "Công cụ" */}
          {canCreate && !finance.data.closed && mode === "ic" && isEditableDraft && !secondaryPanel && (
            <button
              type="button"
              onClick={() => {
                setEditingLine(null);
                setEditModalOpen(true);
              }}
              className="cfn-btn-secondary"
            >
              <Plus size={13} aria-hidden="true" />
              Thêm dòng IC
            </button>
          )}
          {canCreate && !finance.data.closed && (activeQuotation || activeRevision) && (
            <Link
              href={worksheetHref(activeRevision ?? undefined)}
              className="cfn-btn-secondary"
            >
              <Pencil size={13} aria-hidden="true" />
              Sửa trên bảng tính
            </Link>
          )}

          {/* Single dropdown for ALL secondary actions */}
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
                {mode === "quotation" ? (
                  <>
                    {activeQuotation && (
                      <>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setToolsOpen(false);
                            setPreviewQuotation(activeQuotation);
                          }}
                          className="cfn-menu-item"
                        >
                          <Eye size={14} className="text-[#6b7280]" aria-hidden="true" />
                          Xem bản gửi khách
                        </button>
                        <Link
                          href={`/projects/${finance.project.id}/costflow/quotations/${activeQuotation.id}/print`}
                          target="_blank"
                          role="menuitem"
                          onClick={() => setToolsOpen(false)}
                          className="cfn-menu-item"
                        >
                          <Printer size={14} className="text-[#6b7280]" aria-hidden="true" />
                          In PDF báo giá
                        </Link>
                      </>
                    )}
                    <div className="cfn-menu-sep" />
                    <Link
                      href={worksheetHref(activeRevision ?? undefined)}
                      role="menuitem"
                      onClick={() => setToolsOpen(false)}
                      className="cfn-menu-item"
                    >
                      <ExternalLink size={14} className="text-[#6b7280]" aria-hidden="true" />
                      Mở bảng tính chi tiết
                    </Link>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setToolsOpen(false);
                        setSecondaryPanel("vendors");
                      }}
                      className="cfn-menu-item"
                    >
                      <Building2 size={14} className="text-[#6b7280]" aria-hidden="true" />
                      Xem theo nhà cung cấp
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setToolsOpen(false);
                        setSecondaryPanel("schedule");
                      }}
                      className="cfn-menu-item"
                    >
                      <CalendarClock size={14} className="text-[#6b7280]" aria-hidden="true" />
                      Lịch thanh toán NCC
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setToolsOpen(false);
                        setSecondaryPanel("revisions");
                      }}
                      className="cfn-menu-item"
                    >
                      <GitCompare size={14} className="text-[#6b7280]" aria-hidden="true" />
                      So sánh phiên bản IC
                    </button>
                    <div className="cfn-menu-sep" />
                    <Link
                      href={worksheetHref(activeRevision ?? undefined)}
                      role="menuitem"
                      onClick={() => setToolsOpen(false)}
                      className="cfn-menu-item"
                    >
                      <ExternalLink size={14} className="text-[#6b7280]" aria-hidden="true" />
                      Mở bảng tính chi tiết
                    </Link>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* MODE A: QUOTATION */}
      {mode === "quotation" && (
        <>
          {!activeQuotation ? (
            <div className="cfn-empty">
              Chưa có báo giá nào cho dự án này.
            </div>
          ) : (
            <>
              <div className="cfn-summary-line">
                <span>
                  BG-{String(activeQuotation.number).padStart(2, "0")} · Trước VAT:{" "}
                  <strong title={exactMoney(quotationProjection?.amount?.net ?? "0")}>
                    {shortMoney(quotationProjection?.amount?.net ?? "0")}
                  </strong>
                </span>
                <span>
                  Sau VAT:{" "}
                  <strong title={exactMoney(quotationProjection?.amount?.gross ?? "0")}>
                    {shortMoney(quotationProjection?.amount?.gross ?? "0")}
                  </strong>
                </span>
                <span className="text-xs text-[#9ca3af]">
                  {quotationRows.length} hạng mục · Duyệt BG: Ms. Trinh · HĐ & tạm ứng KH ≤ 10–15 ngày
                </span>
              </div>

              <div className="cfn-table-wrap">
                <table className="cfn-table">
                  <thead>
                    <tr>
                      <th>Hạng mục</th>
                      <th>Định lượng</th>
                      <th className="cfn-num">Trước VAT</th>
                      <th className="cfn-num">Sau VAT</th>
                    </tr>
                  </thead>
                  <tbody>
                    {quotationRows.map(row => (
                      <tr key={row.id}>
                        <td>
                          <div className="font-medium text-[#111827]">{row.name || "Chưa đặt tên"}</div>
                          {row.description && row.description !== row.name && (
                            <div className="text-xs text-[#9ca3af] mt-0.5 line-clamp-1">{row.description}</div>
                          )}
                        </td>
                        <td className="text-xs text-[#6b7280] tabular-nums whitespace-nowrap">
                          {row.quantity || "1"} {row.unit || ""}
                          {row.days && row.days !== "1" ? ` × ${row.days} ngày` : ""}
                        </td>
                        <td className="cfn-num font-medium">
                          {row.amount ? displayMoney(row.amount.net) : "—"}
                        </td>
                        <td className="cfn-num text-[#6b7280]">
                          {row.amount ? displayMoney(row.amount.gross) : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </>
      )}

      {/* MODE B: INTERNAL COST (IC) */}
      {mode === "ic" && (
        <>
          {!activeRevision ? (
            <div className="cfn-empty">Chưa có dự toán nội bộ (IC) nào.</div>
          ) : secondaryPanel ? (
            <div className="space-y-4">
              <button
                type="button"
                onClick={() => setSecondaryPanel(null)}
                className="cfn-btn-ghost text-xs"
              >
                <ArrowLeft size={13} aria-hidden="true" />
                Quay lại bảng dự toán IC-R{activeRevision.number}
              </button>

              <div className="cfn-flat-host">
                {secondaryPanel === "vendors" && (
                  <InternalCostVendorView
                    revisionNumber={activeRevision.number}
                    lines={activeRevision.lines}
                    vendors={vendors}
                  />
                )}
                {secondaryPanel === "schedule" && (
                  <VendorPaymentScheduleTable
                    finance={finance}
                    revision={activeRevision}
                    canCreate={canCreate && !finance.data.closed}
                    onOpenAdvance={onOpenAdvance}
                  />
                )}
                {secondaryPanel === "revisions" && (
                  <div className="space-y-6">
                    <IcQuotationUpdates
                      finance={finance}
                      revision={activeRevision}
                      editable={isEditableDraft && canCreate && !finance.data.closed}
                    />
                    <IcRevisionDiff revision={activeRevision} revisions={revisions} />
                  </div>
                )}
              </div>
            </div>
          ) : (
            <>
              <div className="cfn-summary-line">
                <span>
                  IC-R{activeRevision.number} · Tổng Net:{" "}
                  <strong title={exactMoney(icNet)}>{shortMoney(icNet)}</strong>
                </span>
                {overallMargin && (
                  <span>
                    Biên lãi dự kiến: <strong className="text-[#059669]">{overallMargin}%</strong>
                  </span>
                )}
                <span className="text-xs text-[#9ca3af]">
                  {icLines.length} hạng mục · Duyệt IC trễ nhất 1 tuần trước event
                </span>
              </div>

              <div className="cfn-table-wrap">
                <table className="cfn-table">
                  <thead>
                    <tr>
                      <th>Hạng mục & NCC</th>
                      <th className="cfn-num">Giá vốn (Net)</th>
                      <th className="cfn-num">Biên lãi</th>
                      <th className="cfn-num">Trạng thái</th>
                    </tr>
                  </thead>
                  <tbody>
                    {icLines.map(line => {
                      const matchedQ = matchIcLineToQuotation(line, quotations);
                      const margin = matchedQ?.line.cost && line.cost ? calculateMargin(matchedQ.line.cost, line.cost) : null;
                      const vendorName =
                        (line.vendorId && vendorsMap.get(line.vendorId)) ||
                        "Chưa chọn NCC";

                      return (
                        <tr
                          key={line.id}
                          className="is-interactive"
                          onClick={() => {
                            setEditingLine(line);
                            setEditModalOpen(true);
                          }}
                        >
                          <td>
                            <div className="font-medium text-[#111827]">{line.description}</div>
                            <div className="text-xs text-[#9ca3af] mt-0.5">{vendorName}</div>
                          </td>
                          <td className="cfn-num font-medium">
                            {line.cost ? displayMoney(line.cost.net) : "—"}
                          </td>
                          <td className="cfn-num">
                            {margin ? (
                              <span
                                className={`text-xs font-medium ${
                                  !margin.isPositive
                                    ? "text-[#dc2626]"
                                    : margin.percentNum < 25
                                      ? "text-[#d97706]"
                                      : "text-[#059669]"
                                }`}
                              >
                                {margin.percentDisplay}
                              </span>
                            ) : (
                              <span className="text-xs text-[#9ca3af]">—</span>
                            )}
                          </td>
                          <td className="cfn-num">
                            <span className={`cfn-status ${activeRevision.effective ? "is-ok" : "is-info"}`}>
                              {activeRevision.effective ? "Hiệu lực" : "Bản nháp"}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </>
      )}

      {/* Modals */}
      {previewQuotation && (
        <Dialog
          open={!!previewQuotation}
          onClose={() => setPreviewQuotation(null)}
          title={`Bản gửi khách · BG-${String(previewQuotation.number).padStart(2, "0")}`}
          className="tf-dialog-wide"
        >
          <CustomerQuotationView
            quotation={projectQuotation(previewQuotation)}
            project={finance.project.name}
          />
        </Dialog>
      )}

      <Dialog
        open={createQuotationOpen}
        onClose={() => onCreateQuotationOpenChange(false)}
        title="Tạo báo giá mới"
        description="Chọn cách khởi tạo báo giá cho dự án."
      >
        <div className="space-y-3">
          <Link
            href={`/projects/${finance.project.id}/costflow/quotations/new`}
            className="flex items-center justify-between rounded-lg border border-[#e5e7eb] p-4 hover:border-[#9ca3af] hover:bg-[#fafafa]"
          >
            <div>
              <div className="text-sm font-semibold text-[#111827]">Lập báo giá trên bảng tính</div>
              <div className="text-xs text-[#6b7280] mt-0.5">Soạn thảo trực tiếp theo từng nhóm hạng mục</div>
            </div>
            <ExternalLink size={15} className="text-[#9ca3af]" aria-hidden="true" />
          </Link>
          <div className="flex items-center justify-between rounded-lg border border-[#e5e7eb] p-4">
            <div>
              <div className="text-sm font-semibold text-[#111827]">Nhập từ file Excel (.xlsx)</div>
              <div className="text-xs text-[#6b7280] mt-0.5">Tự động nhận diện hạng mục và đơn giá</div>
            </div>
            <ExcelIntakeDialog
              projectId={finance.project.id}
              version={finance.version}
              disabled={!canCreate || finance.data.closed}
            />
          </div>
        </div>
      </Dialog>

      {activeRevision && editModalOpen && (
        <EditIcLineModal
          key={editingLine?.id ?? "new-ic-line"}
          open={editModalOpen}
          onClose={() => setEditModalOpen(false)}
          line={editingLine}
          revision={activeRevision}
          request={visibleRequest}
          finance={finance}
          isEditableDraft={isEditableDraft}
          worksheetHref={worksheetHref(activeRevision)}
          onSelectLine={setEditingLine}
        />
      )}
    </div>
  );
}
