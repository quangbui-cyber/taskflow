"use client";

import { useState, useMemo, useRef } from "react";
import Link from "next/link";
import {
  CreditCard,
  AlertCircle,
  Receipt,
  CheckCircle2,
  PenTool,
  ShieldCheck,
} from "lucide-react";
import type { Finance } from "@/components/CostFlowPanel";
import { Button } from "@/components/ui/Button";
import { Input, Select, Textarea } from "@/components/ui/Field";
import { Alert, Badge } from "@/components/ui/Presentation";
import ActionForm from "@/components/CostFlowActionForm";
import AdvanceSettlementAllocator from "@/components/costflow/payments/AdvanceSettlementAllocator";
import { PaymentEntry } from "@/components/costflow/payments/PaymentEntry";
import { VendorInvoiceEditor } from "@/components/costflow/payments/VendorInvoiceEditor";
import { RetainedPaymentEditor } from "@/components/costflow/payments/RetainedPaymentEditor";
import { ApprovedActualPaymentEditor } from "@/components/costflow/payments/ApprovedActualPaymentEditor";
import { PaymentRequestEditor } from "@/components/costflow/payments/PaymentRequestEditor";
import { Dialog } from "@/components/ui/Dialog";
import { isSensitiveField } from "@/lib/ui/formValues";
import { confirmDiscardChanges } from "@/lib/ui/useDirtyGuard";
import { SignaturePad } from "@/components/SignaturePad";
import { displayMoney } from "@/lib/costflow/money";

type Props = {
  open: boolean;
  onClose: () => void;
  finance: Finance;
  user: { id: string; role: string };
  canCreate: boolean;
  initialKind?: string;
  initialRecipientKey?: string;
  initialAmount?: string;
  initialTitle?: string;
  initialExpenseIds?: string[];
  initialScheduleMilestoneId?: string;
  initialTab?: "create" | "beneficiary";
  onSuccess?: () => void;
};

export default function ExpenseRequestModal({
  open,
  onClose,
  finance,
  user,
  canCreate,
  initialKind = "ADVANCE",
  initialRecipientKey = "",
  initialAmount = "",
  initialTitle = "",
  initialExpenseIds = [],
  initialScheduleMilestoneId = "",
  initialTab = "create",
  onSuccess,
}: Props) {
  const canonicalExpenses = (finance.actualCosts?.lines ?? []).map(line => ({
    id: line.id,
    recipientKey: line.recipientKey,
    fundingSource: line.fundingSource,
    description: line.description,
    cost: line.cost ?? { gross: line.amount },
    approved: line.reviewState === "approved",
  }));
  const dialogRef = useRef<HTMLDivElement>(null);
  const handleClose = async () => { if ((await confirmDiscardChanges(dialogRef.current))) onClose(); };
  const [activeTab, setActiveTab] = useState<"create" | "beneficiary">(initialTab);
  const [kind, setKind] = useState(initialKind);
  const [advanceMode, setAdvanceMode] = useState<"MULTI" | "SINGLE">("MULTI");
  const [requestSource, setRequestSource] = useState("");
  const [amountInput, setAmountInput] = useState(initialAmount);
  const [titleInput, setTitleInput] = useState(initialTitle);
  const [selectedRecipientKey, setSelectedRecipientKey] = useState(initialRecipientKey);
  const [selectedExpenseIds, setSelectedExpenseIds] = useState<string[]>(initialExpenseIds);
  const [feedbackNotice, setFeedbackNotice] = useState("");
  const [signingError, setSigningError] = useState("");
  const [signPadOpen, setSignPadOpen] = useState(false);
  const [signatureData, setSignatureData] = useState<string | null>(null);
  const [signaturePin, setSignaturePin] = useState<string | null>(null);

  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setKind(initialKind);
      setSelectedRecipientKey(initialRecipientKey);
      setAmountInput(initialAmount);
      setTitleInput(initialTitle);
      setSelectedExpenseIds(initialExpenseIds);
      setActiveTab(initialTab);
      setRequestSource("");
      setAdvanceMode("MULTI");
      setFeedbackNotice("");
      setSignatureData(null);
      setSignaturePin(null);
      setSignPadOpen(false);
    }
  }

  const usersMap = useMemo(() => new Map(finance.users.map(u => [u.id, u.name])), [finance.users]);

  const recipients = useMemo(() => [
    ...finance.project.members.map(m => ({
      value: `USER:${m.userId}`,
      label: `${usersMap.get(m.userId) ?? "Nhân viên"} (Nội bộ)`
    })),
    ...finance.data.beneficiaries.map(b => ({
      value: `VENDOR:${b.id}`,
      label: `${b.name} (NCC)`
    }))
  ], [finance.project.members, finance.data.beneficiaries, usersMap]);

  const originalRequest = finance.requests.find(r => r.id === requestSource);
  const sourceDossier = finance.paymentDossiers?.find(dossier => dossier.requestId === requestSource);
  const correctionRequest = finance.requests.find(request => request.parentId === requestSource && request.state === "DRAFT");
  const correctionDossier = finance.paymentDossiers?.find(dossier => dossier.requestId === correctionRequest?.id);
  const effectiveRevision = finance.data.revisions.find(r => r.effective);

  if (!open) return null;

  const isMultiAdvance = kind === "ADVANCE" && advanceMode === "MULTI" && !requestSource;

  return (
    <Dialog open={open} onClose={handleClose} title={activeTab === "create" ? "Trình soạn thảo hồ sơ đề nghị chi" : "Quản lý người thụ hưởng & Nhà cung cấp"} className="tf-expense-request-dialog">
      <div ref={dialogRef} className="space-y-5" onChangeCapture={event => { const field = event.target; if (signatureData && (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement || field instanceof HTMLSelectElement) && field.form && !isSensitiveField(field.name)) { setSignatureData(null); setSignaturePin(null); setSigningError("Đã sửa sau khi ký, cần ký lại"); } }}>
        <p className="text-sm text-[var(--text-secondary)]">{activeTab === "create" ? "Lập tạm ứng, thanh toán hoặc hoàn ứng để trình duyệt." : "Thông tin người thụ hưởng dùng để đối soát thanh toán."}</p>
        {/* Tab Switcher */}
        <div className="flex border-b border-[var(--border)] gap-6 text-xs font-semibold">
          <button
            type="button"
            onClick={async () => { if (activeTab === "create" || (await confirmDiscardChanges(dialogRef.current))) setActiveTab("create"); }}
            className={`pb-2.5 transition-colors relative flex items-center gap-1.5 ${
              activeTab === "create"
                ? "text-[var(--primary)] border-b-2 border-[var(--primary)] font-bold"
                : "text-[var(--text-secondary)] hover:text-[var(--foreground)]"
            }`}
          >
            <Receipt size={14} aria-hidden="true" />
            <span>Lập hồ sơ đề nghị</span>
          </button>

          <button
            type="button"
            onClick={async () => { if (activeTab === "beneficiary" || (await confirmDiscardChanges(dialogRef.current))) setActiveTab("beneficiary"); }}
            className={`pb-2.5 transition-colors relative flex items-center gap-1.5 ${
              activeTab === "beneficiary"
                ? "text-[var(--primary)] border-b-2 border-[var(--primary)] font-bold"
                : "text-[var(--text-secondary)] hover:text-[var(--foreground)]"
            }`}
          >
            <CreditCard size={14} aria-hidden="true" />
            <span>Danh bạ thụ hưởng ({finance.data.beneficiaries.length})</span>
          </button>
        </div>

        {feedbackNotice && <Alert tone="success" title={feedbackNotice} />}

        {/* TAB 1: LẬP HỒ SƠ CHI */}
        {activeTab === "create" && (
          <div className="space-y-4">
            <PaymentEntry kind={kind} disabled={!!requestSource} onChange={async next => { if (next !== kind && !(await confirmDiscardChanges(dialogRef.current))) return; setKind(next); setSelectedExpenseIds([]); setSignatureData(null); setSignaturePin(null); }} />

                    {/* 1. Chọn làm mới hoặc trình lại */}
                    <Select
                      label="Chế độ lập hồ sơ"
                      value={requestSource}
                      onChange={async e => {
                        const id = e.target.value;
                        if (id !== requestSource && !(await confirmDiscardChanges(dialogRef.current))) return;
                        setRequestSource(id);
                        const source = finance.requests.find(r => r.id === id);
                        if (source) { setKind(source.kind); setTitleInput(source.title); setAmountInput(source.payload.amount ?? ""); setSelectedRecipientKey(source.payload.recipientKey ?? ""); setSelectedExpenseIds(source.payload.expenseIds ?? []); }
                        setSignatureData(null); setSignaturePin(null);
                      }}
                    >
                      <option value="">Lập hồ sơ đề nghị mới</option>
                      {finance.requests
                        .filter(
                          r =>
                            r.creatorId === user.id &&
                            ["RETURNED", "REJECTED"].includes(r.state) &&
                            ["ADVANCE", "VENDOR_PAYMENT", "REIMBURSEMENT"].includes(r.kind)
                        )
                        .map(r => (
                          <option key={r.id} value={r.id}>
                            Trình lại: {r.title} (#{r.id.slice(-8)})
                          </option>
                        ))}
                    </Select>


            {/* Chế độ tạm ứng nếu kind === ADVANCE */}
            {kind === "ADVANCE" && !requestSource && (
              <div className="flex flex-wrap items-center gap-2 p-1.5 rounded-lg bg-[var(--surface-soft)] border border-[var(--border)] text-xs font-medium">
                <span className="text-[var(--text-secondary)] px-2">Hình thức:</span>
                <button
                  type="button"
                  onClick={async () => { if (advanceMode === "MULTI" || (await confirmDiscardChanges(dialogRef.current))) setAdvanceMode("MULTI"); }}
                  className={`px-3 py-1 rounded-md transition-all ${
                    advanceMode === "MULTI"
                      ? "bg-[var(--surface)] text-[var(--foreground)] shadow-sm font-semibold"
                      : "text-[var(--text-secondary)] hover:text-[var(--foreground)]"
                  }`}
                >
                  ĐNTU đa khoản (Nhiều mục/NCC theo IC)
                </button>
                <button
                  type="button"
                  onClick={async () => { if (advanceMode === "SINGLE" || (await confirmDiscardChanges(dialogRef.current))) setAdvanceMode("SINGLE"); }}
                  className={`px-3 py-1 rounded-md transition-all ${
                    advanceMode === "SINGLE"
                      ? "bg-[var(--surface)] text-[var(--foreground)] shadow-sm font-semibold"
                      : "text-[var(--text-secondary)] hover:text-[var(--foreground)]"
                  }`}
                >
                  Tạm ứng đơn khoản (Nhanh)
                </button>
              </div>
            )}

            {/* NẾU LÀ ĐNTU ĐA KHOẢN */}
            {!canCreate || finance.data.closed ? <Alert tone="warning" title="Chưa thể lập hồ sơ chi">Cần quyền người lập và dự án chưa đóng tài chính.</Alert> : originalRequest && ["VENDOR_PAYMENT", "REIMBURSEMENT"].includes(kind) ? <RetainedPaymentEditor key={`${originalRequest.id}:${originalRequest.version}`} finance={finance} source={originalRequest} onCreated={() => { onSuccess?.(); onClose(); }} /> : kind === "VENDOR_PAYMENT" && !requestSource ? <VendorInvoiceEditor finance={finance} onBack={() => setKind("ADVANCE")} onCreated={() => { onSuccess?.(); onClose(); }} /> : kind === "REIMBURSEMENT" ? <ApprovedActualPaymentEditor finance={finance} source={originalRequest} onCreated={() => { onSuccess?.(); onClose(); }} /> : originalRequest && kind === "ADVANCE" && sourceDossier ? correctionDossier ? <PaymentRequestEditor key={correctionDossier.requestId} finance={finance} draft={correctionDossier} onCreated={() => { onSuccess?.(); onClose(); }} /> : <ActionForm finance={finance} command="CREATE_PAYMENT_CORRECTION_DRAFT" requestId={originalRequest.id} label="Mở bản sửa ĐNTU"><p className="tf-ui-help">Tạo bản sửa liên kết, giữ từng khoản và chứng từ của hồ sơ nguồn.</p></ActionForm> : isMultiAdvance ? (
              <div className="pt-2">
                <PaymentRequestEditor
                  showEntryChoice={false}
                  finance={finance}
                  initialScheduleMilestoneId={initialScheduleMilestoneId}
                  onCreated={() => {
                    setFeedbackNotice("Đề nghị tạm ứng đa khoản đã được gửi duyệt thành công.");
                    setTimeout(() => {
                      onSuccess?.();
                      onClose();
                    }, 800);
                  }}
                />
              </div>
            ) : (
              <>
                {kind !== "ADVANCE" && <AdvanceSettlementAllocator kind={kind as "VENDOR_PAYMENT" | "REIMBURSEMENT"} />}
                {canCreate && !finance.data.closed ? (
                  <ActionForm
                    confirmationPreview={finance.paymentSubmissionPreview}
                    key={requestSource || "new-request"}
                    finance={finance}
                    command={kind === "ADVANCE" ? "CREATE_REQUEST" : kind === "VENDOR_PAYMENT" ? "PAYMENT" : "ADVANCE_SETTLEMENT"}
                    onSensitiveReset={() => { setSignatureData(null); setSignaturePin(null); }}
                    label="Gửi duyệt hồ sơ"
                    showSubmit={false}
                    onSuccess={() => {
                      setFeedbackNotice("Hồ sơ đã được gửi thành công và đưa vào luồng Trình duyệt.");
                      setTimeout(() => {
                        onSuccess?.();
                        onClose();
                      }, 800);
                    }}
                  >
                    <input type="hidden" name="kind" value={kind} />
                    <input type="hidden" name="signatureData" value={signatureData ?? ""} />
                    <input type="hidden" name="signaturePin" value={signaturePin ?? ""} />
                    {requestSource && <input type="hidden" name="parentRequestId" value={requestSource} />}

                {/* Ghi chú quy tắc hiệu lực */}
                <div className="p-3 rounded-xl border border-[var(--border)] bg-[var(--surface-soft)] space-y-1 text-xs text-[var(--text-secondary)]">
                  <div className="flex items-center gap-2 text-[var(--foreground)] font-semibold">
                    <AlertCircle size={14} className="text-amber-500" aria-hidden="true" />
                    <span>Quy tắc hiệu lực giải ngân thanh toán:</span>
                  </div>
                  <p>
                    • Phiếu ĐNHTU và ĐNTT có thể tạo trước trong quá trình thực hiện dự án.
                  </p>
                  <p>
                    • Phiếu <strong>chỉ có hiệu lực giải ngân tiền thực tế</strong> khi các khoản chi phí AC tương ứng <strong>được phê duyệt</strong> đầy đủ (hoặc duyệt ngoại lệ).
                  </p>
                </div>

                {/* 3. Tiêu đề hồ sơ */}
                <Input
                  name="title"
                  label="Tên hồ sơ đề nghị"
                  value={titleInput}
                  onChange={e => setTitleInput(e.target.value)}
                  placeholder="Ví dụ: Tạm ứng tiền thi công booth tại sự kiện..."
                  required
                />

                {/* 4. Chọn revision IC & Người nhận */}
                <div className="grid gap-3 sm:grid-cols-2">
                  <Select
                    name="revisionId"
                    label="IC căn cứ ngân sách"
                    defaultValue={originalRequest?.payload.revisionId ?? effectiveRevision?.id ?? ""}
                    required
                  >
                    <option value="">Chọn bản IC căn cứ</option>
                    {finance.data.revisions.filter(r => r.effective).map(r => (
                      <option key={r.id} value={r.id}>
                        IC-R{r.number} {r.effective ? "(IC có hiệu lực)" : "(Chưa hiệu lực)"}
                      </option>
                    ))}
                  </Select>

                  <Select
                    name="recipientKey"
                    label="Người nhận tiền / Thụ hưởng"
                    value={selectedRecipientKey}
                    onChange={e => setSelectedRecipientKey(e.target.value)}
                    required
                  >
                    <option value="">Chọn người nhận</option>
                    {recipients.map(r => (
                      <option key={r.value} value={r.value}>{r.label}</option>
                    ))}
                  </Select>
                </div>

                {/* Gắn kèm khoản chi AC đối với VENDOR_PAYMENT */}
                {kind === "VENDOR_PAYMENT" && selectedRecipientKey && (
                  <div className="p-3 rounded-xl border border-[var(--border)] bg-[var(--surface-soft)] space-y-2">
                    <span className="text-xs font-semibold text-[var(--foreground)] block">
                      Khoản chi AC liên quan (Tùy chọn gắn kèm):
                    </span>
                    {canonicalExpenses.filter(e => e.recipientKey === selectedRecipientKey && e.fundingSource === "VENDOR_PAYMENT").length > 0 ? (
                      <div className="space-y-1.5">
                        {canonicalExpenses
                          .filter(e => e.recipientKey === selectedRecipientKey && e.fundingSource === "VENDOR_PAYMENT")
                          .map(exp => {
                            const isChecked = selectedExpenseIds.includes(exp.id);
                            const isApproved = exp.approved;
                            return (
                              <label key={exp.id} className="flex items-center justify-between p-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-xs cursor-pointer hover:border-[var(--text-secondary)]">
                                <div className="flex items-center gap-2">
                                  <input
                                    type="checkbox"
                                    checked={isChecked}
                                    onChange={e => {
                                      const next = e.target.checked
                                        ? [...selectedExpenseIds, exp.id]
                                        : selectedExpenseIds.filter(id => id !== exp.id);
                                      setSelectedExpenseIds(next);
                                      if (next.length > 0) {
                                        const sumGross = canonicalExpenses
                                          .filter(item => next.includes(item.id))
                                          .reduce((acc, item) => acc + (parseFloat(item.cost.gross) || 0), 0);
                                        setAmountInput(String(Math.round(sumGross)));
                                      }
                                    }}
                                  />
                                  <div>
                                    <span className="font-semibold text-[var(--foreground)] block">{exp.description}</span>
                                    <span className="text-[11px] text-[var(--text-secondary)]">
                                      Gồm VAT: {displayMoney(exp.cost.gross)} · {isApproved ? "Đã duyệt AC" : "Chờ duyệt AC"}
                                    </span>
                                  </div>
                                </div>
                                <Badge tone={isApproved ? "success" : "warning"}>
                                  {isApproved ? "AC đã duyệt" : "Chờ duyệt AC"}
                                </Badge>
                              </label>
                            );
                          })}
                      </div>
                    ) : (
                      <p className="text-xs text-[var(--text-secondary)]">Chưa có khoản chi trực tiếp nào được ghi nhận cho đối tác này.</p>
                    )}
                    <input type="hidden" name="expenseIds" value={JSON.stringify(selectedExpenseIds)} />
                  </div>
                )}

                {/* Tóm tắt tình trạng AC đối với REIMBURSEMENT */}
                {kind === "REIMBURSEMENT" && selectedRecipientKey && (
                  <div className="p-3 rounded-xl border border-[var(--border)] bg-[var(--surface-soft)] space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-[var(--foreground)]">
                        Các khoản chi phí AC của nhân sự này:
                      </span>
                      {(() => {
                        const mExpenses = canonicalExpenses.filter(e => e.recipientKey === selectedRecipientKey);
                        const allApproved = mExpenses.length > 0 && mExpenses.every(e => e.approved);
                        return (
                          <Badge tone={allApproved ? "success" : "warning"}>
                            {allApproved ? "Đủ điều kiện thanh toán (AC đã duyệt)" : "Tạo trước (Chờ duyệt AC để giải ngân)"}
                          </Badge>
                        );
                      })()}
                    </div>
                    {canonicalExpenses.filter(e => e.recipientKey === selectedRecipientKey).length > 0 ? (
                      <div className="space-y-1 text-xs">
                        {canonicalExpenses.filter(e => e.recipientKey === selectedRecipientKey).map(exp => (
                          <div key={exp.id} className="flex items-center justify-between p-1.5 rounded bg-[var(--surface)] text-[11px]">
                            <span>{exp.description} ({displayMoney(exp.cost.gross)})</span>
                            <span className={exp.approved ? "text-[var(--success)] font-medium" : "text-amber-600 font-medium"}>
                              {exp.approved ? "✓ Đã duyệt AC" : "⏳ Chờ duyệt AC"}
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-xs text-[var(--text-secondary)]">Chưa ghi nhận khoản chi AC nào của nhân sự này.</p>
                    )}
                  </div>
                )}

                {/* 5. Số tiền đề nghị */}
                {kind !== "REIMBURSEMENT" && (
                  <div className="space-y-1">
                    <Input
                      name="amount"
                      label="Số tiền đề nghị (VND)"
                      value={amountInput}
                      onChange={e => setAmountInput(e.target.value)}
                      required
                      inputMode="decimal"
                      placeholder="Nhập số tiền không dấu chấm"
                    />
                    {amountInput && !isNaN(Number(amountInput)) && Number(amountInput) > 0 && (
                      <p className="text-xs text-[var(--success)] font-medium">
                        Số tiền: {displayMoney(amountInput)}
                      </p>
                    )}
                  </div>
                )}

                {/* 6. Lý do / Giải trình */}
                <Textarea
                  name="explanation"
                  label="Lý do / Giải trình"
                  defaultValue={originalRequest?.payload.explanation}
                  placeholder="Nêu rõ lý do cần chi, tiến độ dự án hoặc căn cứ hợp đồng..."
                  hint="Tạm ứng bổ sung bắt buộc phải giải thích lý do vì sao cần và không thể tự ứng."
                  required
                />

                {/* Khối Ký xác nhận nội bộ bắt buộc theo WF-04 */}
                <div className="pt-2">
                  {signatureData ? (
                    <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-xl border border-emerald-200 bg-emerald-50/70">
                      <div className="flex items-center gap-3">
                        <div className="w-14 h-9 bg-white rounded border border-emerald-200 p-0.5 flex items-center justify-center overflow-hidden shadow-inner">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={signatureData} alt="Chữ ký người lập" className="max-w-full max-h-full object-contain" />
                        </div>
                        <div>
                          <p className="text-xs font-semibold text-emerald-800 flex items-center gap-1.5">
                            <CheckCircle2 size={13} className="text-emerald-600" />
                            Đã ký xác nhận nội bộ người đề nghị (chờ gửi xác nhận)
                          </p>
                          <p className="text-[10px] text-zinc-500">Mã PIN xác thực: •••••• · Khóa toàn vẹn phiên gửi</p>
                        </div>
                      </div>
                      <Button variant="ghost" size="sm" type="button" onClick={() => setSignPadOpen(true)}>
                        <PenTool size={13} className="mr-1" aria-hidden="true" />
                        Ký lại
                      </Button>
                    </div>
                  ) : (
                    <div className="p-3 rounded-xl border border-amber-200 bg-amber-50/70 flex flex-wrap items-center justify-between gap-2.5">
                      <div className="space-y-0.5">
                        <p className="text-xs font-semibold text-amber-900 flex items-center gap-1.5">
                          <ShieldCheck size={14} className="text-amber-600" />
                          Yêu cầu ký xác nhận nội bộ người lập hồ sơ
                        </p>
                        <p className="text-[11px] text-amber-700">
                          Chứng từ chi bắt buộc ký xác nhận nội bộ và nhập mã PIN 6 số trước khi gửi duyệt.
                        </p>
                      </div>
                      <Button
                        variant="secondary"
                        size="sm"
                        type="button"
                        onClick={() => {
                          if (!titleInput.trim() || (!amountInput && kind !== "REIMBURSEMENT")) {
                            setSigningError("Nhập tiêu đề và số tiền đề nghị trước khi ký xác nhận nội bộ.");
                            return;
                          }
                          setSigningError("");
                          setSignPadOpen(true);
                        }}
                      >
                        <PenTool size={13} className="mr-1" aria-hidden="true" />
                        Ký xác nhận nội bộ
                      </Button>
                    </div>
                  )}
                </div>

                {!signatureData && <p className="tf-ui-help">Nhập tên hồ sơ, số tiền và người nhận, sau đó ký xác nhận nội bộ trước khi gửi.</p>}
                {originalRequest?.payload.revisionId && originalRequest.payload.revisionId !== effectiveRevision?.id && <Alert tone="warning" title="IC nguồn đã thay đổi">Đối chiếu IC của hồ sơ cũ trước khi lập bản mới; hệ thống không tự chuyển nguồn.</Alert>}
                {signingError && <Alert tone="danger" title={signingError} />}
                <div className="flex items-center justify-end border-t border-[var(--border)] pt-4">
                  <Button
                    type="submit"
                    variant="primary"
                    disabled={!signatureData || !!(originalRequest?.payload.revisionId && originalRequest.payload.revisionId !== effectiveRevision?.id)}
                  >
                    Gửi duyệt hồ sơ
                  </Button>
                </div>
              </ActionForm>
            ) : (
              <div className="py-6 text-center text-xs text-[var(--text-secondary)]">
                Chỉ Account hoặc Admin và khi dự án chưa đóng tài chính mới có thể tạo hồ sơ chi mới.
              </div>
            )}
              </>
            )}
          </div>
        )}

        {/* TAB 2: QUẢN LÝ NGƯỜI THỤ HƯỞNG NCC */}
        {activeTab === "beneficiary" && (
          <div className="space-y-5">
            <div className="p-4 rounded-xl border border-[var(--border)] bg-[var(--surface-soft)] space-y-3">
              <div className="flex items-center justify-between pb-2 border-b border-[var(--border)]">
                <h3 className="font-bold text-xs uppercase tracking-wider text-[var(--foreground)]">Danh bạ NCC toàn công ty</h3>
                <Badge tone="info">Kế toán xác nhận theo phiên bản</Badge>
              </div>
              <p className="text-xs text-[var(--text-secondary)]">Tạo và cập nhật NCC tại danh bạ dùng chung; hồ sơ cũ phía dưới chỉ để tra cứu. File ngân hàng không bắt buộc; Kế toán xác minh tài khoản thủ công. File xác nhận ngân hàng không bắt buộc.</p>
              <Link href="/suppliers" className="tf-button-primary tf-button-size-md">Mở danh bạ NCC</Link>
            </div>

            {/* Danh sách người thụ hưởng đã có */}
            <div className="space-y-3">
              <h4 className="text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                Danh sách người thụ hưởng đã đăng ký ({finance.data.beneficiaries.length})
              </h4>
              {finance.data.beneficiaries.length > 0 ? (
                <div className="divide-y divide-[var(--border)] border border-[var(--border)] rounded-xl overflow-hidden bg-[var(--surface)]">
                  {finance.data.beneficiaries.map(b => (
                    <div key={b.id} className="p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div>
                        <div className="flex items-center gap-2">
                          <strong className="text-sm text-[var(--foreground)]">{b.name}</strong>
                          <span className="font-mono text-[10px] px-1.5 py-0.2 rounded bg-[var(--surface-soft)] border border-[var(--border)]">
                            v{b.version}
                          </span>
                        </div>
                        <p className="text-[11px] text-[var(--text-secondary)] mt-0.5">
                          Ngân hàng: <strong>{b.bank}</strong> · STK: <span className="font-mono font-medium">{b.account}</span>
                        </p>
                      </div>
                      <Badge tone="success">Đã lưu hồ sơ</Badge>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="py-4 text-center text-xs text-[var(--text-secondary)] italic">
                  Chưa có nhà cung cấp nào được đăng ký thông tin tài khoản.
                </div>
              )}
            </div>
          </div>
        )}

        {/* Footer */}
        <div className="flex justify-end pt-3 border-t border-[var(--border)]">
          <Button variant="secondary" size="sm" onClick={handleClose}>
            Đóng
          </Button>
        </div>
      </div>

      {signPadOpen && (
        <SignaturePad
          open={signPadOpen}
          onClose={() => setSignPadOpen(false)}
          onConfirm={(dataUrl, pin) => {
            setSignatureData(dataUrl);
            setSignaturePin(pin ?? "");
            setSignPadOpen(false);
          }}
          title={`Ký xác nhận nội bộ người đề nghị — ${
            kind === "ADVANCE"
              ? "Giấy đề nghị tạm ứng"
              : kind === "VENDOR_PAYMENT"
              ? "Giấy đề nghị thanh toán"
              : "Giấy đề nghị hoàn tạm ứng"
          }`}
        />
      )}
    </Dialog>
  );
}
