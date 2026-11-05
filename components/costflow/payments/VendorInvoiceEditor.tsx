"use client";

import { isSensitiveField } from "@/lib/ui/formValues";
import { useBoundSignature } from "@/lib/ui/useBoundSignature";
import { useState } from "react";
import { useFormStatus } from "react-dom";
import ActionForm from "@/components/CostFlowActionForm";
import { confirmDiscardChanges } from "@/lib/ui/useDirtyGuard";
import { vendorPaymentAction } from "@/app/actions/costflow";
import type { Finance } from "@/components/CostFlowPanel";
import { SignaturePad } from "@/components/SignaturePad";
import { Button } from "@/components/ui/Button";
import { Input, Select } from "@/components/ui/Field";
import { Alert, Panel, Table } from "@/components/ui/Presentation";
import { displayMoney } from "@/lib/costflow/money";

export function VendorInvoiceEditor({ finance, onBack, onCreated }: { finance: Finance; onBack: () => void; onCreated: () => void }) {
  const eligible = finance.actualCosts?.lines.filter(line => line.source === "normalized" && line.approvalState === "APPROVED" && line.fundingSource === "VENDOR_PAYMENT" && line.recipientKey.startsWith("SUPPLIER:") && line.versionId && line.approvalId && line.approvalAttemptId) ?? [];
  const recipients = [...new Set(eligible.map(line => line.recipientKey))];
  const [recipientKey, setRecipientKey] = useState(recipients[0] ?? "");
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [invalidated, setInvalidated] = useState(false);
  const [signOpen, setSignOpen] = useState(false);
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [created, setCreated] = useState(false);
  const supplierId = recipientKey.split(":")[1];
  const supplier = finance.suppliers.find(item => item.id === supplierId);
  const bank = supplier?.accounts.find(account => account.recipientKey === recipientKey);
  const rows = eligible.filter(line => line.recipientKey === recipientKey);
  const selections = rows.flatMap(line => {
    const amount = amounts[line.id] ?? "";
    return amount && line.versionId && line.approvalId && line.approvalAttemptId ? [{ stableLineId: line.stableLineId, versionId: line.versionId, approvalId: line.approvalId, approvalAttemptId: line.approvalAttemptId, amount }] : [];
  });

  const signature = useBoundSignature(JSON.stringify({ workspaceVersion: finance.version, recipientKey, supplierVersion: supplier?.version.id, bankVersion: bank?.bankVersionId, selections }));
  const signatureData = signature.signatureData ?? "";
  const signaturePin = signature.signaturePin ?? "";
  return <div onChangeCapture={event => { const field = event.target; if (signatureData && (field instanceof HTMLInputElement || field instanceof HTMLSelectElement || field instanceof HTMLTextAreaElement) && field.form && !isSensitiveField(field.name)) { signature.clear(); setInvalidated(true); } }}><Panel className="space-y-5">
    <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="font-bold">ĐNTT sau AC</h3><p className="tf-ui-help">Chọn AC đã được duyệt cho khoản thanh toán NCC, rồi đính kèm hóa đơn VAT. Có thể mở chứng từ IC liên quan để đối chiếu.</p></div><Button variant="ghost" onClick={async () => { if ((await confirmDiscardChanges())) onBack(); }}>ĐNTU trước AC</Button></div>
    {!eligible.length ? <Alert tone="warning" title="Chưa có AC đủ điều kiện">Cần AC đã ghi nhận và được DD duyệt, nguồn Thanh toán NCC và NCC đã chọn từ danh bạ công ty.</Alert> : <ActionForm confirmationPreview={finance.paymentSubmissionPreview} finance={finance} command="VENDOR_PAYMENT" serverAction={vendorPaymentAction} showSubmit={false} onSensitiveReset={() => { signature.clear(); }} onSuccess={() => setCreated(true)}>
      <input type="hidden" name="projectId" value={finance.project.id} />
      <input type="hidden" name="supplierVersionId" value={supplier?.version.id ?? ""} />
      <input type="hidden" name="bankVersionId" value={bank?.bankVersionId ?? ""} />
      <input type="hidden" name="recipientKey" value={recipientKey} />
      <input type="hidden" name="acSelections" value={JSON.stringify(selections)} />
      <input type="hidden" name="idempotencyKey" value={`DNTT:${finance.project.id}:${idempotencyKey}`} />
      <input type="hidden" name="signatureData" value={signatureData} />
      <input type="hidden" name="signaturePin" value={signaturePin} />
      <Input name="title" label="Tên hồ sơ" required placeholder="ĐNTT hóa đơn NCC" />
      <Select label="Nhà cung cấp / tài khoản" value={recipientKey} onChange={event => { setRecipientKey(event.target.value); setAmounts({}); }}>
        {recipients.map(key => { const [,, bankId] = key.split(":"); const owner = finance.suppliers.find(item => item.id === key.split(":")[1]); const bank = owner?.accounts.find(item => item.id === bankId); return <option key={key} value={key}>{owner?.version.legalName} · {bank?.bankName} •••• {bank?.accountLast4}</option>; })}
      </Select>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Input name="invoiceNumber" label="Số hóa đơn" required />
        <Input name="symbol" label="Ký hiệu" required />
        <Input name="issuedAt" type="date" label="Ngày hóa đơn" required />
        <Input name="sellerTaxCode" label="MST người bán" required defaultValue={supplier?.version.taxCode ?? ""} />
        <Input name="netAmount" label="Tiền trước VAT" inputMode="numeric" required />
        <Input name="vatAmount" label="Tiền VAT" inputMode="numeric" required />
        <Input name="grossAmount" label="Tổng thanh toán" inputMode="numeric" required />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm font-medium">Hóa đơn XML<input className="mt-1 block w-full text-sm" type="file" name="invoiceXml" accept=".xml,application/xml,text/xml" /></label>
        <label className="text-sm font-medium">Hóa đơn PDF<input className="mt-1 block w-full text-sm" type="file" name="invoicePdf" accept=".pdf,application/pdf" /></label>
      </div>
      <Table caption="AC đã duyệt đủ điều kiện thanh toán" hideCaption><thead><tr><th>Chọn / số tiền</th><th>Nội dung</th><th>AC đã duyệt</th><th>Đã gắn hóa đơn</th><th>Nguồn IC</th></tr></thead><tbody>{rows.map(line => {
        const remaining = BigInt(line.amount) - BigInt(line.vendorInvoiceAppliedAmount);
        return <tr key={line.id}><td><Input aria-label={`Số tiền áp dụng ${line.description}`} inputMode="numeric" value={amounts[line.id] ?? ""} onChange={event => setAmounts(current => ({ ...current, [line.id]: event.target.value.replace(/\D/g, "") }))} placeholder={remaining.toString()} /></td><td>{line.description}</td><td>{displayMoney(line.amount)}</td><td>{displayMoney(line.vendorInvoiceAppliedAmount)}</td><td>IC {line.revisionId ?? "phát sinh"}/{line.icLineId ?? "ngoài IC"}</td></tr>;
      })}</tbody></Table>
      <Alert tone="info" title="Một nghĩa vụ cho một hóa đơn">Có thể tải XML, PDF hoặc cả hai nếu cùng metadata. Hai file không tạo hai nghĩa vụ thanh toán.</Alert>
      {created && <Button size="sm" variant="ghost" onClick={onCreated}>Đóng hồ sơ đã tạo</Button>}
      <div className="flex flex-wrap justify-end gap-2"><Button variant="secondary" onClick={() => setSignOpen(true)}>{signatureData ? "Ký lại" : "Ký xác nhận nội bộ"}</Button><VendorSubmit disabled={!signatureData || !selections.length} /></div>
    </ActionForm>}
    {(invalidated || signature.invalidated) && <Alert tone="warning" title="Đã sửa sau khi ký, cần ký lại" />}
    {!signatureData && <p className="tf-ui-help">Chọn AC, nhập thông tin và file hóa đơn, rồi ký xác nhận nội bộ trước khi trình.</p>}
    <SignaturePad open={signOpen} onClose={() => setSignOpen(false)} onConfirm={(data, pin) => { signature.sign(data, pin ?? ""); setInvalidated(false); setSignOpen(false); }} title="Ký xác nhận nội bộ — ĐNTT sau AC" />
  </Panel></div>;
}

function VendorSubmit({ disabled }: { disabled: boolean }) {
  const { pending } = useFormStatus();
  return <Button type="submit" disabled={pending || disabled}>{pending ? "Đang trình…" : "Trình ĐNTT sau AC"}</Button>;
}
