"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  Printer,
  PenTool,
  RotateCcw,
  XCircle,
  ArrowLeft,
  ShieldCheck,
  CheckCircle2,
  Clock,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Textarea } from "@/components/ui/Field";
import { Alert } from "@/components/ui/Presentation";
import { SignaturePad } from "@/components/SignaturePad";
import { documentMoneyInWords, moneyInWords } from "@/lib/costflow/money";
import { workflowQueueAction } from "@/app/actions/workflow";
import { CreativeStationLogo } from "@/components/CreativeStationLogo";
import { DocumentFooter } from "@/components/DocumentFooter";

export type DetailedFinanceLine = {
  stt?: number;
  id: string;
  description: string;
  icLineLabel?: string;
  amount: string;
  recipientName?: string;
  recipientBank?: string;
  recipientAccount?: string;
};

export type WorkflowPrintDocument = {
  code: string;
  title: string;
  kind: string;
  approvedAt: string;
  creatorName: string;
  creatorDepartment?: string;
  creatorPhone?: string;
  projectName?: string;
  templateCode?: string;
  printTemplateVersion?: 1 | 2;
  expectedSettlementDate?: string;
  createdDate?: string;
  amount: string;
  content: string;
  financeLines: readonly { id: string; description: string; amount: string }[];
  detailedLines?: readonly DetailedFinanceLine[];
  signatures: readonly { role: string; name: string; signedAt: string; signaturePngUrl?: string }[];
  projectionSha256?: string;
  signingMode?: "DIGITAL" | "PHYSICAL";
  qrDataUrl?: string;
  isDraft: boolean;

  // Context for interactive in-document actions
  requestId?: string;
  projectId?: string;
  module?: "COSTFLOW" | "WORKFLOW";
  version?: number;
  settlementVersion?: number;
  attemptId?: string | null;
  submittedVersion?: number | null;
  canAct?: boolean;
  currentActorRole?: string;
  currentStepIndex?: number;
  currentAssigneeId?: string;
  currentUser?: { id: string; name?: string; role: string };
  userProfileSignature?: string | null;
};

const ROLE_LABEL: Record<string, string> = {
  CREATOR: "Người lập / Trưởng dự án",
  MANAGER: "Phụ trách bộ phận",
  ACCOUNTANT: "Kế toán / Tài chính",
  CEO: "Giám đốc điều hành",
};

const FORM_LABEL: Record<string, string> = {
  ADVANCE: "GIẤY ĐỀ NGHỊ TẠM ỨNG",
  VENDOR_PAYMENT: "GIẤY ĐỀ NGHỊ THANH TOÁN",
  REIMBURSEMENT: "GIẤY ĐỀ NGHỊ HOÀN TẠM ỨNG",
  PROPOSAL: "TỜ TRÌNH",
  PROPOSAL_ADVANCE: "GIẤY ĐỀ NGHỊ TẠM ỨNG",
  PROPOSAL_ADVANCE_SETTLEMENT: "GIẤY ĐỀ NGHỊ HOÀN TẠM ỨNG",
};

const TEMPLATE_CODE_BY_KIND: Record<string, string> = {
  ADVANCE: "ĐNTU-CS.2026",
  PROPOSAL_ADVANCE: "ĐNTU-CS.2026",
  VENDOR_PAYMENT: "ĐNTT-CS.2026",
  REIMBURSEMENT: "ĐNHTU-CS.2026",
  PROPOSAL_ADVANCE_SETTLEMENT: "ĐNHTU-CS.2026",
  PROPOSAL: "TTR-CS.2026",
};

function formatVnd(value: string) {
  if (!value || !/^\d+$/.test(value)) return "Không áp dụng";
  return `${new Intl.NumberFormat("vi-VN").format(BigInt(value))} VND`;
}

export function WorkflowPrintView({ doc, backHref }: { doc: WorkflowPrintDocument; backHref: string }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  // Dialog & Signing states
  const [signPadOpen, setSignPadOpen] = useState(false);
  const [returnDialogOpen, setReturnDialogOpen] = useState(false);
  const [rejectDialogOpen, setRejectDialogOpen] = useState(false);
  const [actionReason, setActionReason] = useState("");
  const [correctionItems, setCorrectionItems] = useState([""]);
  const [reviewConfirmed, setReviewConfirmed] = useState(false);
  const [actionFeedback, setActionFeedback] = useState<{ error?: string; success?: string } | null>(null);

  const isSettlement = doc.module === "COSTFLOW" && doc.kind === "SETTLEMENT";
  const ceoIcDecision = doc.module === "COSTFLOW" && doc.kind === "IC" && doc.currentActorRole === "CEO";
  const needsCorrectionItems = !ceoIcDecision && !isSettlement;
  const requiresSignature =
    doc.signingMode !== "PHYSICAL" &&
    ["ADVANCE", "VENDOR_PAYMENT", "REIMBURSEMENT", "PROPOSAL", "PROPOSAL_ADVANCE", "PROPOSAL_ADVANCE_SETTLEMENT", "SERVICE_CONTRACT"].includes(doc.kind);

  function openApproveAction() {
    if (doc.currentActorRole === "ACCOUNTANT" && !reviewConfirmed) {
      setActionFeedback({
        error: "Kế toán cần tích xác nhận đã kiểm tra thông tin, chứng từ và phiên bản trước khi duyệt.",
      });
      return;
    }
    setActionFeedback(null);
    if (requiresSignature) {
      setSignPadOpen(true);
    } else {
      handleExecuteAction("APPROVE");
    }
  }

  // Template codes and titles
  const templateCode = doc.templateCode || TEMPLATE_CODE_BY_KIND[doc.kind] || "CS-DOC.2026";
  const currentTemplate = doc.printTemplateVersion === 2 || doc.isDraft;
  const formTitle = FORM_LABEL[doc.kind] ?? doc.title;

  const currentRoleTitle = doc.currentActorRole ? ROLE_LABEL[doc.currentActorRole] ?? doc.currentActorRole : "";

  // Submit action directly via workflowQueueAction
  async function handleExecuteAction(
    decision: "APPROVE" | "RETURN" | "REJECT",
    signatureData?: string,
    signaturePin?: string
  ) {
    if (!doc.requestId) return;
    setActionFeedback(null);

    const formData = new FormData();
    formData.set("module", doc.module || "COSTFLOW");
    formData.set("requestId", doc.requestId);
    formData.set("projectId", doc.projectId || "");
    formData.set("version", String(doc.version ?? 0));
    if (isSettlement && doc.settlementVersion !== undefined) {
      formData.set("settlementVersion", String(doc.settlementVersion));
    }
    formData.set("attemptId", doc.attemptId || "");
    formData.set("submittedVersion", String(doc.submittedVersion ?? ""));
    formData.set("stepIndex", String(doc.currentStepIndex ?? 0));
    formData.set("decision", decision);
    formData.set("reason", actionReason);
    if (decision === "RETURN" && needsCorrectionItems) {
      for (const item of correctionItems) {
        const trimmed = item.trim();
        if (trimmed) formData.append("correctionItems", trimmed);
      }
    }

    if (signatureData) formData.set("signatureData", signatureData);
    if (signaturePin) formData.set("signaturePin", signaturePin);
    if (doc.currentActorRole === "ACCOUNTANT" && reviewConfirmed) {
      formData.set("reviewConfirmed", "yes");
    }

    startTransition(async () => {
      try {
        const result = await workflowQueueAction({}, formData);
        if (result.error) {
          setActionFeedback({ error: result.error });
        } else {
          setActionFeedback({ success: "Thao tác đã được ghi nhận thành công!" });
          setReturnDialogOpen(false);
          setRejectDialogOpen(false);
          setActionReason("");
          setCorrectionItems([""]);
          router.refresh();
        }
      } catch (err) {
        setActionFeedback({
          error: err instanceof Error ? err.message : "Có lỗi xảy ra khi thực hiện thao tác.",
        });
      }
    });
  }

  return (
    <main className="min-h-screen bg-zinc-100 pb-16 print:bg-white print:pb-0">
      {/* 1. STICKY TOP ACTION BAR (Browser only, hidden on paper print) */}
      <nav
        aria-label="Thanh công cụ trình ký và in ấn"
        className="sticky top-0 z-30 mb-6 border-b border-zinc-200 bg-white/95 px-4 py-3 shadow-xs backdrop-blur-md print:hidden"
      >
        <div className="mx-auto flex max-w-[840px] flex-wrap items-center justify-between gap-3">
          {/* Left: Navigation and document state */}
          <div className="flex items-center gap-3">
            <Link
              href={backHref}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 shadow-2xs hover:bg-zinc-50 hover:text-zinc-900 transition-colors"
            >
              <ArrowLeft size={14} aria-hidden="true" />
              <span>Quay lại hồ sơ</span>
            </Link>

            <div className="flex items-center gap-2">
              <span className="font-mono text-xs font-semibold text-zinc-900">{doc.code}</span>
              {doc.isDraft ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-700 border border-amber-200">
                  <Clock size={11} aria-hidden="true" />
                  {doc.currentActorRole ? `Chờ ${ROLE_LABEL[doc.currentActorRole]} duyệt` : "Bản nháp trình ký"}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700 border border-emerald-200">
                  <CheckCircle2 size={11} aria-hidden="true" />
                  Đã duyệt chính thức
                </span>
              )}
            </div>
          </div>

          {/* Right: Actions */}
          <div className="flex items-center gap-2">
            {doc.canAct && (
              <>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={openApproveAction}
                  disabled={isPending}
                  className="bg-indigo-600 hover:bg-indigo-700 text-white font-semibold text-xs shadow-xs"
                >
                  <PenTool size={13} className="mr-1.5" aria-hidden="true" />
                  {requiresSignature ? "Ký xác nhận nội bộ" : "Phê duyệt"}
                </Button>

                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setReturnDialogOpen(true)}
                  disabled={isPending}
                  className="text-xs"
                >
                  <RotateCcw size={13} className="mr-1" aria-hidden="true" />
                  Trả bổ sung
                </Button>

                {!isSettlement && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setRejectDialogOpen(true)}
                    disabled={isPending}
                    className="text-xs text-rose-600 hover:bg-rose-50 hover:text-rose-700"
                  >
                    <XCircle size={13} className="mr-1" aria-hidden="true" />
                    Từ chối
                  </Button>
                )}
              </>
            )}

            <Button
              size="sm"
              variant="secondary"
              onClick={() => window.print()}
              className="text-xs font-medium"
            >
              <Printer size={13} className="mr-1.5 text-zinc-600" aria-hidden="true" />
              In / Lưu PDF
            </Button>
          </div>
        </div>

        {/* Action feedback banners (if any) */}
        {actionFeedback && (
          <div className="mx-auto max-w-[840px] pt-2">
            {actionFeedback.error && <Alert tone="danger" title={actionFeedback.error} />}
            {actionFeedback.success && <Alert tone="success" title={actionFeedback.success} />}
          </div>
        )}

        {/* Guidance banner for active approver */}
        {doc.canAct && (
          <div className="mx-auto max-w-[840px] pt-2 space-y-2">
            {!actionFeedback && (
              <div className="flex items-center gap-2 rounded-lg bg-indigo-50/80 px-3 py-2 text-xs text-indigo-900 border border-indigo-200/80">
                <ShieldCheck size={14} className="text-indigo-600 shrink-0" aria-hidden="true" />
                <span>
                  Bạn đang giữ quyền phê duyệt với vai trò <strong>{currentRoleTitle}</strong>. Bạn có thể bấm nút{" "}
                  <strong>{requiresSignature ? "Ký xác nhận nội bộ" : "Phê duyệt"}</strong> ở trên hoặc{" "}
                  <strong>nhấp trực tiếp vào ô chữ ký</strong> trên trang A4 bên dưới.
                </span>
              </div>
            )}
            {doc.currentActorRole === "ACCOUNTANT" && (
              <label className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-2 text-xs text-amber-950 cursor-pointer">
                <input
                  type="checkbox"
                  checked={reviewConfirmed}
                  onChange={e => setReviewConfirmed(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  Tôi xác nhận đã kiểm tra đủ thông tin, chứng từ, phiên bản và các liên kết nghiệp vụ trước khi chuyển bước.
                </span>
              </label>
            )}
          </div>
        )}
      </nav>

      {/* 2. THE CORPORATE A4 SHEET CANVAS */}
      <article
        className="relative mx-auto min-h-[1123px] max-w-[794px] flex flex-col justify-between overflow-hidden border border-zinc-200 bg-white p-8 sm:p-10 font-serif text-zinc-900 shadow-md print:border-0 print:p-0 print:shadow-none"
      >
        {/* DRAFT WATERMARK */}
        {doc.isDraft && (
          <div
            aria-label="Bản nháp chưa xác minh"
            className="pointer-events-none absolute inset-0 flex rotate-[-28deg] items-center justify-center select-none text-7xl font-bold tracking-widest text-rose-200/60 print:text-rose-100/50"
          >
            BẢN NHÁP
          </div>
        )}

        <div className="space-y-4">
          {/* A. CORPORATE HEADER (Excel Parity: Logo with Tagline on left, Boxed Form Code Badge on right, Centered Title below) */}
          <header className="relative border-b-2 border-zinc-900 pb-3 font-sans">
            <div className="flex items-start justify-between">
              <div className="flex flex-col items-start">
                <CreativeStationLogo withTagline className="h-10 w-auto print:h-9" />
              </div>

              <div className="text-right">
                <div className="inline-block border border-zinc-900 px-2.5 py-0.5 text-xs font-semibold text-zinc-950">
                  Mẫu số: <strong>{templateCode}</strong>
                </div>
                <p className="mt-1 font-mono text-[11px] text-zinc-700">Số: {doc.code}</p>
              </div>
            </div>

            <div className="mt-2 text-center">
              <h1 className="text-xl sm:text-2xl font-bold uppercase tracking-wide text-zinc-950">
                {formTitle}
              </h1>
              {doc.title && doc.title !== formTitle && (
                <p className="mt-0.5 text-xs italic text-zinc-600">
                  V/v: {doc.title}
                </p>
              )}
            </div>
          </header>

          {/* B. METADATA SECTION (Excel Form Fields) */}
          <section className="relative space-y-1.5 text-xs leading-relaxed font-serif text-zinc-900">
            <div className="flex items-baseline">
              <span className="whitespace-nowrap font-medium text-zinc-800">
                {doc.kind === "ADVANCE" || doc.kind === "PROPOSAL_ADVANCE" ? "Người xin tạm ứng:" : "Người đề nghị:"}
              </span>
              <span className="mx-2 flex-1 border-b border-dotted border-zinc-400 font-semibold text-zinc-950 px-1">
                {doc.creatorName || "Người đề nghị"}
              </span>
              <span className="whitespace-nowrap font-medium text-zinc-800 ml-3">Số ĐT:</span>
              <span className="mx-2 min-w-[110px] max-w-[150px] border-b border-dotted border-zinc-400 text-zinc-950 px-1">
                {doc.creatorPhone || "—"}
              </span>
            </div>

            <div className="flex items-baseline">
              <span className="whitespace-nowrap font-medium text-zinc-800">Dự án:</span>
              <span className="mx-2 flex-1 border-b border-dotted border-zinc-400 font-semibold text-zinc-950 px-1">
                {doc.projectName || "Nội bộ Creative Station"}
              </span>
            </div>

            <div className="flex items-baseline">
              <span className="whitespace-nowrap font-medium text-zinc-800">
                {doc.kind === "ADVANCE" || doc.kind === "PROPOSAL_ADVANCE" ? "Ngày hoàn tạm ứng:" : "Thời hạn thanh toán:"}
              </span>
              <span className="mx-2 flex-1 border-b border-dotted border-zinc-400 text-zinc-950 px-1">
                {doc.expectedSettlementDate
                  ? new Date(doc.expectedSettlementDate).toLocaleDateString("vi-VN")
                  : "Theo tiến độ dự án"}
              </span>
            </div>

            {doc.content && (
              <div className="pt-0.5 text-[11px] text-zinc-600">
                <span className="italic">Nội dung đề nghị: </span>
                <span>{doc.content}</span>
              </div>
            )}
          </section>

          {/* C. 5-COLUMN FINANCIAL BREAKDOWN TABLE (EXCEL PARITY) */}
          {((doc.detailedLines && doc.detailedLines.length > 0) || doc.financeLines.length > 0) && (
            <section className="relative font-serif">
              <table className="w-full border-collapse border border-zinc-900 text-xs">
                <thead>
                  <tr className="bg-zinc-50 text-zinc-950 font-bold">
                    <th scope="col" className="border border-zinc-900 p-2 text-center w-[7%]">STT</th>
                    <th scope="col" className="border border-zinc-900 p-2 text-left w-[37%]">Nội dung</th>
                    <th scope="col" className="border border-zinc-900 p-2 text-right w-[18%]">
                      {doc.kind === "ADVANCE" || doc.kind === "PROPOSAL_ADVANCE"
                        ? "Số tiền tạm ứng"
                        : doc.kind === "REIMBURSEMENT" || doc.kind === "PROPOSAL_ADVANCE_SETTLEMENT"
                        ? "Số tiền hoàn ứng"
                        : "Số tiền"}
                    </th>
                    <th scope="col" className="border border-zinc-900 p-2 text-left w-[18%]">Người nhận</th>
                    <th scope="col" className="border border-zinc-900 p-2 text-left w-[20%]">STK - NGÂN HÀNG</th>
                  </tr>
                </thead>
                <tbody>
                  {doc.detailedLines && doc.detailedLines.length > 0 ? (
                    doc.detailedLines.map((line, idx) => (
                      <tr key={line.id || idx}>
                        <td className="border border-zinc-900 p-2 text-center tabular-nums text-zinc-700">
                          {line.stt ?? idx + 1}
                        </td>
                        <td className="border border-zinc-900 p-2 text-zinc-950">
                          <div>{line.description}</div>
                          {line.icLineLabel && (
                            <div className="text-[10px] text-zinc-500 font-sans italic">Mục IC: {line.icLineLabel}</div>
                          )}
                        </td>
                        <td className="border border-zinc-900 p-2 text-right tabular-nums font-semibold text-zinc-950">
                          {formatVnd(line.amount)}
                        </td>
                        <td className="border border-zinc-900 p-2 text-zinc-950 font-medium">
                          {line.recipientName || "—"}
                        </td>
                        <td className="border border-zinc-900 p-2 text-zinc-800 text-[11px] leading-tight font-sans">
                          {line.recipientAccount ? (
                            <div>
                              {line.recipientBank && <div className="font-semibold text-zinc-900">{line.recipientBank}</div>}
                              <div className="font-mono">{line.recipientAccount}</div>
                            </div>
                          ) : (
                            "—"
                          )}
                        </td>
                      </tr>
                    ))
                  ) : (
                    doc.financeLines.map((line, idx) => (
                      <tr key={line.id || idx}>
                        <td className="border border-zinc-900 p-2 text-center tabular-nums text-zinc-700">{idx + 1}</td>
                        <td className="border border-zinc-900 p-2 text-zinc-950">{line.description}</td>
                        <td className="border border-zinc-900 p-2 text-right tabular-nums font-semibold text-zinc-950">{formatVnd(line.amount)}</td>
                        <td className="border border-zinc-900 p-2 text-zinc-600">—</td>
                        <td className="border border-zinc-900 p-2 text-zinc-600">—</td>
                      </tr>
                    ))
                  )}
                  <tr className="font-bold text-zinc-950">
                    <td colSpan={2} className="border border-zinc-900 p-2 text-center uppercase">
                      Tổng cộng
                    </td>
                    <td className="border border-zinc-900 p-2 text-right tabular-nums font-bold">
                      {formatVnd(doc.amount)}
                    </td>
                    <td colSpan={2} className="border border-zinc-900 p-2"></td>
                  </tr>
                </tbody>
              </table>

              {/* SỐ TIỀN BẰNG CHỮ */}
              {/^\d+$/.test(doc.amount) && (
                <div className="mt-2 text-xs text-zinc-950">
                  <span>Bằng chữ: </span>
                  <span className="italic font-medium">{currentTemplate ? documentMoneyInWords(doc.amount) : `${moneyInWords(doc.amount)} đồng`} ./.</span>
                </div>
              )}
            </section>
          )}

          {/* D. 2-TIER SIGNATURE SECTION (Excel Parity: 3 Columns Row 1, Line Divider, Centered CEO Row 2) */}
          <section className="relative pt-2 font-serif">
            <div className="text-right text-xs italic text-zinc-800 pr-4 mb-2">
              {doc.approvedAt
                ? `Ngày ${new Date(doc.approvedAt).getDate()} tháng ${new Date(doc.approvedAt).getMonth() + 1} năm ${new Date(doc.approvedAt).getFullYear()}`
                : doc.createdDate
                ? `Ngày ${new Date(doc.createdDate).getDate()} tháng ${new Date(doc.createdDate).getMonth() + 1} năm ${new Date(doc.createdDate).getFullYear()}`
                : "Ngày ... tháng ... năm ..."}
            </div>

            {/* TẦNG 1: 3 CỘT (ACCOUNTANT - MANAGER - CREATOR) */}
            <div className="grid grid-cols-3 gap-3 text-center text-xs">
              {(["ACCOUNTANT", "MANAGER", "CREATOR"] as const).map(role => {
                const signature = doc.signatures.find(item => item.role === role);
                const isCurrentTurn = doc.canAct && doc.currentActorRole === role;
                const displayName = signature?.name || (role === "CREATOR" ? doc.creatorName : "");

                return (
                  <div
                    key={role}
                    className={`flex min-h-32 flex-col justify-between rounded p-2 transition-all ${
                      isCurrentTurn
                        ? "border-amber-400 bg-amber-50/40 ring-2 ring-amber-300 print:border-transparent print:bg-white print:ring-0"
                        : "border border-transparent bg-white"
                    }`}
                  >
                    <div className="space-y-0.5">
                      <strong className="block text-xs font-bold text-zinc-950">
                        {ROLE_LABEL[role]}
                      </strong>
                      <span className="block text-[10px] text-zinc-500 italic">
                        (Ký, ghi rõ họ tên)
                      </span>
                    </div>

                    {/* Vùng chữ ký */}
                    <div className="my-1 flex flex-1 flex-col items-center justify-center min-h-[50px]">
                      {signature?.signaturePngUrl ? (
                        /* eslint-disable-next-line @next/next/no-img-element */
                        <img
                          src={signature.signaturePngUrl}
                          alt={`Chữ ký ${signature.name}`}
                          className="max-h-12 max-w-full object-contain"
                        />
                      ) : signature?.name ? (
                        <div className="flex flex-col items-center">
                          <span className="text-[10px] font-bold text-emerald-800 font-sans tracking-tight">
                            ĐÃ DUYỆT ĐIỆN TỬ
                          </span>
                          {signature.signedAt && (
                            <span className="text-[9px] text-zinc-400 font-mono">
                              {new Date(signature.signedAt).toLocaleDateString("vi-VN")}
                            </span>
                          )}
                        </div>
                      ) : isCurrentTurn ? (
                        <button
                          type="button"
                          onClick={openApproveAction}
                          className="group flex w-full flex-col items-center justify-center rounded border-2 border-dashed border-amber-400 bg-amber-50/70 p-1.5 transition-all hover:bg-amber-100 print:hidden cursor-pointer"
                          title={currentTemplate ? "Ký xác nhận nội bộ" : "Bấm để ký xác nhận nội bộ"}
                        >
                          <PenTool size={13} className="text-amber-600 mb-0.5 group-hover:scale-110 transition-transform" />
                          <span className="text-[10px] font-bold text-amber-900">{currentTemplate ? "Ký xác nhận nội bộ" : "Bấm để ký xác nhận nội bộ"}</span>
                        </button>
                      ) : (
                        <div className="h-10"></div>
                      )}
                    </div>

                    <div className="pt-1">
                      <p className="font-bold text-zinc-950 uppercase text-[11px] tracking-wide">
                        {displayName || "—"}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>

            <hr className="my-2 border-t border-zinc-900" />

            {/* TẦNG 2: GIÁM ĐỐC (CEO - CĂN GIỮA) */}
            <div className="mx-auto max-w-xs text-center text-xs">
              {(() => {
                const role = "CEO";
                const signature = doc.signatures.find(item => item.role === role);
                const isCurrentTurn = doc.canAct && doc.currentActorRole === role;

                return (
                  <div
                    className={`flex min-h-32 flex-col justify-between rounded p-2 transition-all ${
                      isCurrentTurn
                        ? "border-amber-400 bg-amber-50/40 ring-2 ring-amber-300 print:border-transparent print:bg-white print:ring-0"
                        : "border border-transparent bg-white"
                    }`}
                  >
                    <div className="space-y-0.5">
                      <strong className="block text-xs font-bold text-zinc-950">
                        {ROLE_LABEL[role]}
                      </strong>
                      <span className="block text-[10px] text-zinc-500 italic">
                        (Phê duyệt & Đóng dấu)
                      </span>
                    </div>

                    <div className="my-1 flex flex-1 flex-col items-center justify-center min-h-[50px] relative">
                      {signature?.signaturePngUrl ? (
                        <div className="relative">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={signature.signaturePngUrl}
                            alt={`Chữ ký ${signature.name}`}
                            className="max-h-12 max-w-full object-contain"
                          />
                          <div className="absolute -top-2 -right-4 rounded border border-rose-600 bg-rose-50/90 px-1 py-0.2 text-[8px] font-black tracking-widest text-rose-700 rotate-[12deg]">
                            ĐÃ DUYỆT
                          </div>
                        </div>
                      ) : signature?.name ? (
                        <div className="flex flex-col items-center">
                          <div className="w-6 h-6 rounded-full border border-emerald-600 flex items-center justify-center text-emerald-700 font-bold text-xs mb-0.5">
                            ✓
                          </div>
                          <span className="text-[9px] font-bold text-emerald-800 uppercase tracking-tight">
                            ĐÃ PHÊ DUYỆT
                          </span>
                        </div>
                      ) : isCurrentTurn ? (
                        <button
                          type="button"
                          onClick={openApproveAction}
                          className="group flex w-full flex-col items-center justify-center rounded border-2 border-dashed border-amber-400 bg-amber-50/70 p-1.5 transition-all hover:bg-amber-100 print:hidden cursor-pointer"
                          title={currentTemplate ? "CEO phê duyệt và ký xác nhận nội bộ" : "CEO nhấp để phê duyệt và ký xác nhận nội bộ"}
                        >
                          <PenTool size={13} className="text-amber-600 mb-0.5 group-hover:scale-110 transition-transform" />
                          <span className="text-[10px] font-bold text-amber-900">CEO phê duyệt</span>
                        </button>
                      ) : (
                        <div className="h-10"></div>
                      )}
                    </div>

                    <div className="pt-1">
                      <p className="font-bold text-zinc-950 uppercase text-[11px] tracking-wide">
                        {signature?.name ?? "—"}
                      </p>
                    </div>
                  </div>
                );
              })()}
            </div>
          </section>
        </div>

        {/* E. SECURITY VERIFICATION & BOTTOM VECTOR FOOTER */}
        <div className="mt-auto pt-4 space-y-2">
          {/* SECURITY & QR CODE */}
          <section className="relative flex items-end justify-between border-t border-zinc-200 pt-2 font-sans text-xs text-zinc-600">
            <div className="max-w-md space-y-0.5">
              <p className="text-[10px] leading-tight">
                {doc.isDraft
                  ? "Bản xem trước được cấp cho người có quyền; không phải bản đã xác minh."
                  : currentTemplate ? "Bản in từ hồ sơ đã duyệt, có kiểm tra mã băm và xác thực nguồn phát hành." : "Bản in theo đúng phiên bản hồ sơ đã được duyệt."}
              </p>
              {doc.projectionSha256 && (
                <p className="break-all font-mono text-[9px] text-zinc-500">
                  SHA-256: {doc.projectionSha256}
                </p>
              )}
              <p className="text-[9px] text-zinc-400">Không phải chứng thư hoặc chữ ký số CA.</p>
              {currentTemplate && <p className="text-[9px] text-zinc-400">Mẫu hiển thị v2 · Ký xác nhận nội bộ</p>}
            </div>

            {!doc.isDraft && doc.qrDataUrl && (
              <div className="text-center">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={doc.qrDataUrl}
                  alt="QR đối chiếu phiên bản đã duyệt"
                  width={72}
                  height={72}
                  className="mx-auto"
                />
                <p className="mt-0.5 text-[9px] text-zinc-500 font-mono">Quét để tra cứu</p>
              </div>
            )}
          </section>

          {/* F. CORPORATE FOOTER STRIPE (Standard Vector with Izmir Font) */}
          <footer className="relative pt-1">
            <DocumentFooter variant="color" className="w-full h-auto block" />
          </footer>
        </div>
      </article>

      {/* 3. SIGNATURE PAD MODAL (CLICK-TO-SIGN) */}
      {signPadOpen && (
        <SignaturePad
          open={signPadOpen}
          onClose={() => setSignPadOpen(false)}
          onConfirm={(dataUrl, pin) => {
            setSignPadOpen(false);
            handleExecuteAction("APPROVE", dataUrl, pin);
          }}
          userName={doc.currentUser?.name}
          userRoleTitle={currentRoleTitle}
          userProfileSignature={doc.userProfileSignature}
          title={`Ký xác nhận nội bộ — ${doc.title}`}
          loading={isPending}
        />
      )}

      {/* 4. RETURN CORRECTION MODAL */}
      <Dialog
        open={returnDialogOpen}
        onClose={() => setReturnDialogOpen(false)}
        title="Trả hồ sơ yêu cầu bổ sung / sửa đổi"
        description="Ý kiến và nội dung yêu cầu sửa sẽ được gửi lại cho người lập."
      >
        <div className="space-y-4">
          <Textarea
            label={ceoIcDecision ? "Ghi chú của CEO (không bắt buộc)" : "Lý do chung khi trả hồ sơ"}
            value={actionReason}
            onChange={e => setActionReason(e.target.value)}
            hint={ceoIcDecision ? "Có thể để trống khi CEO trả IC." : "Bắt buộc ghi rõ lý do trả hồ sơ."}
            required={!ceoIcDecision}
            rows={3}
          />
          {needsCorrectionItems && (
            <fieldset className="space-y-2.5">
              <legend className="text-xs font-semibold text-zinc-800">Nội dung cần sửa (ít nhất 1 mục)</legend>
              {correctionItems.map((item, index) => (
                <div key={index} className="flex items-end gap-2">
                  <Textarea
                    label={`Nội dung ${index + 1}`}
                    value={item}
                    onChange={e =>
                      setCorrectionItems(prev => prev.map((val, i) => (i === index ? e.target.value : val)))
                    }
                    required
                    rows={2}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={correctionItems.length === 1 || isPending}
                    onClick={() => setCorrectionItems(prev => prev.filter((_, i) => i !== index))}
                  >
                    Bỏ
                  </Button>
                </div>
              ))}
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={isPending}
                onClick={() => setCorrectionItems(prev => [...prev, ""])}
              >
                Thêm nội dung
              </Button>
            </fieldset>
          )}
          <div className="flex justify-end gap-2 pt-2 border-t border-zinc-100">
            <Button variant="secondary" onClick={() => setReturnDialogOpen(false)} disabled={isPending}>
              Hủy
            </Button>
            <Button
              variant="danger"
              onClick={() => handleExecuteAction("RETURN")}
              disabled={
                isPending ||
                (!ceoIcDecision && !actionReason.trim()) ||
                (needsCorrectionItems && !correctionItems.some(item => item.trim()))
              }
              loading={isPending}
              loadingLabel="Đang xử lý…"
            >
              Xác nhận trả hồ sơ
            </Button>
          </div>
        </div>
      </Dialog>

      {/* 5. REJECT MODAL */}
      <Dialog
        open={rejectDialogOpen}
        onClose={() => setRejectDialogOpen(false)}
        title="Từ chối phê duyệt hồ sơ"
        description="Hồ sơ sẽ bị chuyển sang trạng thái từ chối."
      >
        <div className="space-y-4">
          <Textarea
            label="Lý do từ chối"
            value={actionReason}
            onChange={e => setActionReason(e.target.value)}
            hint="Bắt buộc ghi rõ lý do không chấp thuận hồ sơ."
            required
            rows={4}
          />
          <div className="flex justify-end gap-2 pt-2 border-t border-zinc-100">
            <Button variant="secondary" onClick={() => setRejectDialogOpen(false)} disabled={isPending}>
              Hủy
            </Button>
            <Button
              variant="danger"
              onClick={() => handleExecuteAction("REJECT")}
              disabled={isPending || !actionReason.trim()}
              loading={isPending}
              loadingLabel="Đang từ chối…"
            >
              Xác nhận từ chối
            </Button>
          </div>
        </div>
      </Dialog>
    </main>
  );
}
