"use client";

import { useBoundSignature } from "@/lib/ui/useBoundSignature";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Copy, Plus, Trash2, CheckCircle2, PenTool, ShieldCheck } from "lucide-react";
import ActionForm from "@/components/CostFlowActionForm";
import { confirmDiscardChanges } from "@/lib/ui/useDirtyGuard";
import { Button, IconButton } from "@/components/ui/Button";
import { Input, Select, Textarea } from "@/components/ui/Field";
import { DateField } from "@/components/TemporalFields";
import { Dialog } from "@/components/ui/Dialog";
import { Alert, Panel, Table } from "@/components/ui/Presentation";
import { SignaturePad } from "@/components/SignaturePad";
import type { Finance } from "@/components/CostFlowPanel";
import { PaymentRequestPreview, type PaymentPreviewLine } from "./PaymentRequestPreview";
import { VendorInvoiceEditor } from "./VendorInvoiceEditor";

type EditableLine = { stableKey: string; description: string; amount: string; lineId: string; recipientKey: string; revisionId?: string; evidenceIds?: string[] };

const newLine = (): EditableLine => ({
  stableKey: crypto.randomUUID(),
  description: "",
  amount: "",
  lineId: "",
  recipientKey: "",
});

type SavedDossier = NonNullable<Finance["paymentDossiers"]>[number];

export function PaymentRequestEditor({ finance, onCreated, draft, initialScheduleMilestoneId = "", showEntryChoice = true }:
  { finance: Finance; onCreated: () => void; draft?: SavedDossier; initialScheduleMilestoneId?: string; showEntryChoice?: boolean }) {
  const revision = draft ? finance.data.revisions.find(item => item.id === draft.lines[0]?.icRevisionId) : finance.data.revisions.find(item => item.effective);
  const [entryMode, setEntryMode] = useState<"ADVANCE" | "VENDOR_PAYMENT">("ADVANCE");
  const scheduleMilestone = initialScheduleMilestoneId
    ? finance.data.vendorPaymentMilestones?.find(item => item.id === initialScheduleMilestoneId && item.revisionId === revision?.id)
    : undefined;
  const draftRequest = draft ? finance.requests.find(request => request.id === draft.requestId) : undefined;
  const scheduledVendor = scheduleMilestone ? finance.suppliers.find(item => item.id === scheduleMilestone.vendorId) : undefined;
  const [title, setTitle] = useState(draft?.title ?? (scheduleMilestone ? `Tạm ứng ${scheduleMilestone.title} - ${scheduledVendor?.version.legalName ?? "NCC"}` : ""));
  const [milestone, setMilestone] = useState(draft?.milestone ?? scheduleMilestone?.title ?? "");
  const [explanation, setExplanation] = useState(typeof draftRequest?.payload.explanation === "string" ? draftRequest.payload.explanation : "");
  const [expectedSettlementDate, setExpectedSettlementDate] = useState(draftRequest?.payload.expectedSettlementDate ?? "");
  const [previewOpen, setPreviewOpen] = useState(false);
  const [signPadOpen, setSignPadOpen] = useState(false);
  const [lines, setLines] = useState<EditableLine[]>(() => {
    if (draft?.lines.length) return draft.lines.map(line => ({ stableKey: line.stableKey, description: line.description, amount: line.amount, lineId: line.icLineId, recipientKey: line.recipientKey, revisionId: line.icRevisionId, evidenceIds: line.evidenceManifest.flatMap(doc => doc.id ? [doc.id] : []) }));
    if (scheduleMilestone?.lineAllocations?.length) return scheduleMilestone.lineAllocations.map(allocation => ({
      stableKey: crypto.randomUUID(),
      description: revision?.lines.find(line => line.id === allocation.lineId)?.description ?? scheduleMilestone.title,
      amount: allocation.amount,
      lineId: allocation.lineId,
      recipientKey: finance.suppliers.find(item => item.id === scheduleMilestone.vendorId)?.accounts.find(item => item.isPrimary)?.recipientKey ?? `VENDOR:${scheduleMilestone.vendorId}`,
    }));
    return [newLine()];
  });
  const recipients = useMemo(() => [
    ...finance.project.members.map(member => ({ key: `USER:${member.userId}`, label: `${finance.users.find(user => user.id === member.userId)?.name ?? "Nhân viên"} (nội bộ)` })),
    ...finance.data.beneficiaries.map(beneficiary => ({ key: `VENDOR:${beneficiary.id}`, label: `${beneficiary.name} (NCC)` })),
    ...finance.suppliers.flatMap(supplier => supplier.accounts.map(account => ({ key: account.recipientKey, label: `${supplier.version.legalName} · ${account.bankName} •••• ${account.accountLast4}${account.isPrimary ? " (mặc định)" : ""}` }))),
  ], [finance.data.beneficiaries, finance.project.members, finance.suppliers, finance.users]);
  const update = (stableKey: string, patch: Partial<EditableLine>) => setLines(current => current.map(line => line.stableKey === stableKey ? { ...line, ...patch } : line));
  const move = (index: number, delta: number) => setLines(current => {
    const target = index + delta;
    if (target < 0 || target >= current.length) return current;
    const next = [...current];
    [next[index], next[target]] = [next[target], next[index]];
    return next;
  });
  const submittedLines = lines.map(line => ({
    stableKey: line.stableKey,
    description: line.description,
    amount: line.amount,
    revisionId: line.revisionId ?? revision?.id ?? "",
    lineId: line.lineId,
    recipientKey: line.recipientKey,
    supplierVersionId: draft?.supplierSnapshots.find(snapshot => snapshot.recipientKey === line.recipientKey)?.frozenSupplierVersionId ?? finance.suppliers.find(supplier => supplier.accounts.some(account => account.recipientKey === line.recipientKey))?.version.id,
    bankVersionId: draft?.supplierSnapshots.find(snapshot => snapshot.recipientKey === line.recipientKey)?.frozenBankVersionId ?? finance.suppliers.flatMap(supplier => supplier.accounts).find(account => account.recipientKey === line.recipientKey)?.bankVersionId,
    evidenceIds: line.evidenceIds ?? [],
  }));
  const { signatureData, signaturePin, invalidated, sign, clear } = useBoundSignature(JSON.stringify({ title, milestone, explanation, expectedSettlementDate, submittedLines, suppliers: finance.suppliers.map(supplier => [supplier.version.id, supplier.accounts.map(account => account.bankVersionId)]) }));
  const previewLines: PaymentPreviewLine[] = lines.map(line => ({
    ...line,
    sourceLabel: revision?.lines.find(source => source.id === line.lineId)?.description ?? "",
    recipientLabel: recipients.find(recipient => recipient.key === line.recipientKey)?.label ?? "",
  }));
  const clientTotal = lines.reduce((sum, line) => /^\d+$/.test(line.amount) ? sum + BigInt(line.amount) : sum, BigInt(0)).toString();
  const duplicate = (line: EditableLine, index: number) => setLines(current => [
    ...current.slice(0, index + 1),
    { ...line, stableKey: crypto.randomUUID() },
    ...current.slice(index + 1),
  ]);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [removeKey, setRemoveKey] = useState<string | null>(null);
  const remove = (stableKey: string) => {
    const target = lines.find(item => item.stableKey === stableKey);
    if (target && (target.description.trim() || target.amount.trim())) {
      setRemoveKey(stableKey); return;
    }
    setLines(current => current.filter(item => item.stableKey !== stableKey));
  };

  if (draft?.supplierSnapshots.some(snapshot => snapshot.currentSupplierVersionId !== snapshot.frozenSupplierVersionId || snapshot.currentBankVersionId !== snapshot.frozenBankVersionId)) return <Alert tone="warning" title="NCC hoặc tài khoản của hồ sơ nguồn đã đổi phiên bản">Cần đối soát thông tin trước khi trình lại; hệ thống không tự thay nguồn người nhận.</Alert>;
  if (!draft && entryMode === "VENDOR_PAYMENT") return <VendorInvoiceEditor finance={finance} onCreated={onCreated} onBack={() => setEntryMode("ADVANCE")} />;
  if (!revision || !revision.effective || (draft && draft.lines.some(line => line.icRevisionId !== revision.id))) return <Alert tone="warning" title="Chưa có IC hiệu lực">IC nguồn của hồ sơ không còn phù hợp để gửi. Đối chiếu và chọn lại nguồn rõ ràng trước khi lập hồ sơ; hệ thống không tự đổi sang IC mới.</Alert>;
  return <Panel className="space-y-5">
    {!draft && showEntryChoice && <div className="flex flex-wrap gap-2" aria-label="Chọn loại hồ sơ chi"><Button size="sm" variant="primary">ĐNTU trước AC</Button><Button size="sm" variant="secondary" onClick={async () => { if ((await confirmDiscardChanges())) setEntryMode("VENDOR_PAYMENT"); }}>ĐNTT sau AC</Button></div>}
    <div>
      <h3 className="font-bold text-base text-[var(--foreground)]">{draft ? "Sửa và gửi lại ĐNTU" : "Đề nghị tạm ứng đa khoản"}</h3>
      <p className="tf-ui-help">Một hồ sơ có thể gồm nhiều NCC/nhân viên. Từng khoản giữ nguồn IC riêng; tổng hiển thị chỉ là xem trước và được máy chủ tính lại. Bản đã gửi trước đó không bị sửa.</p>
    </div>
    <ActionForm confirmationPreview={finance.paymentSubmissionPreview} finance={finance} command={draft ? "RESUBMIT_PAYMENT_DOSSIER" : "CREATE_PAYMENT_DOSSIER"} requestId={draft?.requestId} label={draft ? "Gửi lại toàn bộ ĐNTU" : "Gửi duyệt ĐNTU đa khoản"} showSubmit={false} onSensitiveReset={clear} onSuccess={onCreated}>
      <input type="hidden" name="kind" value="ADVANCE" />
      <input type="hidden" name="scheduleMilestoneId" value={scheduleMilestone?.id ?? ""} />
      <input type="hidden" name="lines" value={JSON.stringify(submittedLines)} />
      <input type="hidden" name="clientTotal" value={clientTotal} />
      <input type="hidden" name="signatureData" value={signatureData ?? ""} />
      <input type="hidden" name="signaturePin" value={signaturePin ?? ""} />
      <div className="grid gap-3 md:grid-cols-2">
        <Input name="title" label="Tên hồ sơ" value={title} onChange={event => setTitle(event.target.value)} required placeholder="Ví dụ: Tạm ứng chuẩn bị sự kiện" />
        <Input name="milestone" label="Mốc hồ sơ chung" value={milestone} onChange={event => setMilestone(event.target.value)} required placeholder="Ví dụ: Đợt chuẩn bị và đặt cọc" />
      </div>
      <Textarea name="explanation" label="Giải trình chung" value={explanation} onChange={event => setExplanation(event.target.value)} hint="Bắt buộc khi tổng một nguồn vượt số tham chiếu IC; không tự tạo phiên bản IC." />
      <DateField name="expectedSettlementDate" label="Hạn hoàn ứng dự kiến" value={expectedSettlementDate} onChange={setExpectedSettlementDate} required helperText="Quá hạn sẽ hiển thị cảnh báo vàng; không tự động chặn hồ sơ tạm ứng mới có giải trình." />
      <div className="tf-payment-line-editor space-y-3">
        <div className="tf-payment-line-table" aria-label="Bảng nhập các khoản đề nghị trên desktop">
          <Table caption="Các khoản trong đề nghị tạm ứng" hideCaption>
            <thead><tr><th scope="col">Khoản</th><th scope="col">Dòng IC hiệu lực</th><th scope="col">Người nhận</th><th scope="col">Số tiền VND</th><th scope="col">Thao tác</th></tr></thead>
            <tbody>{lines.map((line, index) => <tr key={line.stableKey}>
              <td><Input aria-label={`Nội dung khoản ${index + 1}`} aria-required="true" value={line.description} onChange={event => update(line.stableKey, { description: event.target.value })} /></td>
              <td><Select aria-label={`Dòng IC của khoản ${index + 1}`} aria-required="true" value={line.lineId} onChange={event => update(line.stableKey, { lineId: event.target.value })}>
                <option value="">Chọn dòng IC</option>{revision.lines.map(source => <option key={source.id} value={source.id}>{source.description}</option>)}
              </Select></td>
              <td><Select aria-label={`Người nhận khoản ${index + 1}`} aria-required="true" value={line.recipientKey} onChange={event => update(line.stableKey, { recipientKey: event.target.value })}>
                <option value="">Chọn người nhận</option>{recipients.map(recipient => <option key={recipient.key} value={recipient.key}>{recipient.label}</option>)}
              </Select></td>
              <td><Input aria-label={`Số tiền khoản ${index + 1}`} aria-required="true" inputMode="numeric" pattern="[0-9]+" value={line.amount} onChange={event => update(line.stableKey, { amount: event.target.value.replace(/\D/g, "") })} /></td>
              <td><div className="flex flex-wrap gap-1">
                <IconButton aria-label={`Đưa khoản ${index + 1} lên`} variant="ghost" size="sm" disabled={index === 0} onClick={() => move(index, -1)}><ArrowUp size={15} aria-hidden="true" /></IconButton>
                <IconButton aria-label={`Đưa khoản ${index + 1} xuống`} variant="ghost" size="sm" disabled={index === lines.length - 1} onClick={() => move(index, 1)}><ArrowDown size={15} aria-hidden="true" /></IconButton>
                <IconButton aria-label={`Nhân đôi khoản ${index + 1}`} variant="ghost" size="sm" onClick={() => duplicate(line, index)}><Copy size={15} aria-hidden="true" /></IconButton>
                <IconButton aria-label={`Xóa khoản ${index + 1}`} variant="ghost" size="sm" disabled={lines.length === 1} onClick={() => remove(line.stableKey)}><Trash2 size={15} aria-hidden="true" /></IconButton>
              </div></td>
            </tr>)}</tbody>
          </Table>
        </div>
        <div className="tf-payment-line-cards" aria-label="Các khoản đề nghị trên điện thoại">
        {lines.map((line, index) => <fieldset key={line.stableKey} className="rounded-xl border border-[var(--border)] bg-[var(--surface-soft)] p-3 space-y-3">
          <legend className="px-1 text-sm font-semibold">Khoản {index + 1}</legend>
          <div className="grid gap-3 lg:grid-cols-4">
            <Input label="Nội dung" aria-required="true" value={line.description} onChange={event => update(line.stableKey, { description: event.target.value })} />
            <Select label="Dòng IC hiệu lực" aria-required="true" value={line.lineId} onChange={event => update(line.stableKey, { lineId: event.target.value })}>
              <option value="">Chọn dòng IC</option>
              {revision.lines.map(source => <option key={source.id} value={source.id}>{source.description}</option>)}
            </Select>
            <Select label="Người nhận" aria-required="true" value={line.recipientKey} onChange={event => update(line.stableKey, { recipientKey: event.target.value })}>
              <option value="">Chọn người nhận</option>
              {recipients.map(recipient => <option key={recipient.key} value={recipient.key}>{recipient.label}</option>)}
            </Select>
            <Input label="Số tiền VND" aria-required="true" inputMode="numeric" pattern="[0-9]+" value={line.amount} onChange={event => update(line.stableKey, { amount: event.target.value.replace(/\D/g, "") })} />
          </div>
          <div className="flex flex-wrap justify-end gap-1">
            <IconButton aria-label={`Đưa khoản ${index + 1} lên`} variant="ghost" size="sm" disabled={index === 0} onClick={() => move(index, -1)}><ArrowUp size={15} aria-hidden="true" /></IconButton>
            <IconButton aria-label={`Đưa khoản ${index + 1} xuống`} variant="ghost" size="sm" disabled={index === lines.length - 1} onClick={() => move(index, 1)}><ArrowDown size={15} aria-hidden="true" /></IconButton>
            <IconButton aria-label={`Nhân đôi khoản ${index + 1}`} variant="ghost" size="sm" onClick={() => duplicate(line, index)}><Copy size={15} aria-hidden="true" /></IconButton>
            <IconButton aria-label={`Xóa khoản ${index + 1}`} variant="ghost" size="sm" disabled={lines.length === 1} onClick={() => remove(line.stableKey)}><Trash2 size={15} aria-hidden="true" /></IconButton>
          </div>
        </fieldset>)}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" onClick={() => setLines(current => [...current, newLine()])}><Plus size={15} className="mr-1" aria-hidden="true" />Thêm khoản</Button>
          <Button variant="secondary" size="sm" onClick={() => setPreviewOpen(true)}>Xem trước hồ sơ gửi duyệt</Button>
        </div>

        {/* Khối Ký xác nhận nội bộ hồ sơ */}
        <div className="pt-2">
          {signatureData ? (
            <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-xl border border-[var(--success-border,#bbf7d0)] bg-[var(--success-soft,#f0fdf4)]">
              <div className="flex items-center gap-3">
                <div className="w-16 h-10 bg-[var(--surface,#ffffff)] rounded border border-[var(--border)] p-0.5 flex items-center justify-center overflow-hidden shadow-inner">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={signatureData} alt="Chữ ký người lập" className="max-w-full max-h-full object-contain" />
                </div>
                <div>
                  <p className="text-xs font-semibold text-[var(--success,#15803d)] flex items-center gap-1.5">
                    <CheckCircle2 size={14} className="text-[var(--success,#16a34a)]" aria-hidden="true" />
                    Đã nhập chữ ký, chờ gửi duyệt
                  </p>
                  <p className="text-xs text-[var(--text-secondary)]">PIN sẽ được máy chủ kiểm tra khi gửi</p>
                </div>
              </div>
              <Button variant="ghost" size="sm" type="button" onClick={() => setSignPadOpen(true)}>
                <PenTool size={13} className="mr-1" aria-hidden="true" />
                Ký lại
              </Button>
            </div>
          ) : (
            <div className="p-3.5 rounded-xl border border-[var(--warning-border,#fde68a)] bg-[var(--warning-soft,#fffbeb)] flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-0.5">
                <p className="text-xs font-semibold text-[var(--warning,#b45309)] flex items-center gap-1.5">
                  <ShieldCheck size={14} className="text-[var(--warning,#d97706)]" aria-hidden="true" />
                  Cần ký xác nhận nội bộ
                </p>
                <p className="text-xs text-[var(--text-secondary)]">
                  Nhập chữ ký và PIN 6 số trước khi gửi duyệt hồ sơ chi.
                </p>
              </div>
              <Button
                variant="secondary"
                size="sm"
                type="button"
                onClick={() => {
                  if (!title.trim() || !milestone.trim() || !lines.length || !lines[0].description) {
                    setValidationError("Vui lòng nhập Tên hồ sơ, Mốc chung và ít nhất 1 khoản chi trước khi ký xác nhận nội bộ.");
                    return;
                  }
                  setValidationError(null);
                  setSignPadOpen(true);
                }}
              >
                <PenTool size={13} className="mr-1" aria-hidden="true" />
                Ký xác nhận nội bộ
              </Button>
            </div>
          )}
        </div>

        {invalidated && <Alert tone="warning" title="Đã sửa sau khi ký, cần ký lại" />}
        {!signatureData && <p className="tf-ui-help">Nhập đủ tên hồ sơ, mốc, người nhận, số tiền, dòng IC và hạn hoàn ứng, sau đó ký xác nhận nội bộ để gửi.</p>}
        {validationError && (
          <Alert tone="danger" title="Chưa đủ thông tin để ký">
            {validationError}
          </Alert>
        )}

        <div className="flex flex-wrap items-center justify-between border-t border-[var(--border)] pt-4 gap-3">
          <div className="text-xs text-[var(--text-secondary)]">
            Tổng đề nghị: <strong className="text-[var(--foreground)] font-mono text-sm">{new Intl.NumberFormat("vi-VN").format(Number(clientTotal || 0))} VND</strong>
          </div>
          <Button
            type="submit"
            variant="primary"
            disabled={!signatureData}
          >
            {draft ? "Gửi lại toàn bộ ĐNTU" : "Gửi duyệt ĐNTU đa khoản"}
          </Button>
        </div>
      </div>
    </ActionForm>
    <ConfirmDialog open={removeKey !== null} onClose={() => setRemoveKey(null)} title="Xóa khoản đang nhập" confirmLabel="Xóa khoản" danger consequences={["Khoản này sẽ được bỏ khỏi nội dung đang nhập; hồ sơ đã lưu chưa thay đổi."]} onConfirm={() => { setLines(current => current.filter(line => line.stableKey !== removeKey)); setRemoveKey(null); }} />
    <Dialog open={previewOpen} onClose={() => setPreviewOpen(false)} title="Xem trước hồ sơ gửi duyệt" description="Đây là bản xem trước. Hệ thống sẽ kiểm tra và tính lại số tiền khi bạn gửi hồ sơ.">
      <PaymentRequestPreview title={title} milestone={milestone} explanation={explanation} revisionLabel={`IC-R${revision.number}`} lines={previewLines} />
    </Dialog>
    <SignaturePad
      open={signPadOpen}
      onClose={() => setSignPadOpen(false)}
      onConfirm={(dataUrl, pin) => {
        sign(dataUrl, pin ?? "");
        setSignPadOpen(false);
      }}
      title="Ký xác nhận nội bộ người đề nghị — Đề nghị tạm ứng đa khoản"
    />
  </Panel>;
}
