"use client";
import { useState } from "react";
import { useFormStatus } from "react-dom";
import ActionForm from "@/components/CostFlowActionForm";
import { vendorPaymentAction } from "@/app/actions/costflow";
import type { Finance, Request } from "@/components/CostFlowPanel";
import type { PaymentActualSource } from "@/lib/costflow/paymentTypes";
import { useBoundSignature } from "@/lib/ui/useBoundSignature";
import { confirmDiscardChanges } from "@/lib/ui/useDirtyGuard";
import { SignaturePad } from "@/components/SignaturePad";
import { Button } from "@/components/ui/Button";
import { Input, Select, Textarea } from "@/components/ui/Field";
import { Alert, Panel, Table } from "@/components/ui/Presentation";
import { displayMoney } from "@/lib/costflow/money";

const INVOICE_FIELDS = [["invoiceNumber", "Số hóa đơn"], ["symbol", "Ký hiệu"], ["issuedAt", "Ngày hóa đơn"], ["sellerTaxCode", "MST người bán"], ["netAmount", "Tiền trước VAT"], ["vatAmount", "Tiền VAT"], ["grossAmount", "Tổng gồm VAT"]] as const;
type InvoiceField = typeof INVOICE_FIELDS[number][0];

export function VendorInvoiceEditor({ finance, source, onBack, onCreated }: { finance: Finance; source?: Request; onBack: () => void; onCreated: () => void }) {
  const dossier = finance.paymentDossiers?.find(item => item.requestId === source?.id);
  const originalInvoice = source?.payload && "invoice" in source.payload && source.payload.invoice && typeof source.payload.invoice === "object" ? source.payload.invoice as Record<string, unknown> : {};
  const current: PaymentActualSource[] = (finance.actualCosts?.lines ?? []).filter(line => line.source === "normalized" && line.approvalState === "APPROVED" && line.fundingSource === "VENDOR_PAYMENT" && line.recipientKey.startsWith("SUPPLIER:") && line.versionId && line.approvalId && line.approvalAttemptId)
    .map(line => ({ stableLineId: line.stableLineId, versionId: line.versionId!, version: line.version!, approvalId: line.approvalId!, approvalAttemptId: line.approvalAttemptId!, description: line.description, icRevisionId: line.revisionId, icLineId: line.icLineId, recipientKey: line.recipientKey, fundingSource: line.fundingSource ?? "", amount: line.amount, approved: true, originalRequestedAmount: "", vendorInvoiceAppliedAmount: line.vendorInvoiceAppliedAmount }));
  const eligible = [...new Map([...current, ...(dossier?.actualSources ?? [])].filter(line => line.fundingSource === "VENDOR_PAYMENT" && line.recipientKey.startsWith("SUPPLIER:")).map(line => [line.versionId, line])).values()];
  const recipients = [...new Set(eligible.map(line => line.recipientKey))];
  const initialRecipient = dossier?.recipients[0]?.recipientKey ?? recipients[0] ?? "";
  const [recipientKey, setRecipientKey] = useState(initialRecipient);
  const [title, setTitle] = useState(source?.title ?? "");
  const [explanation, setExplanation] = useState("");
  const [invoice, setInvoice] = useState<Record<InvoiceField, string>>(() => Object.fromEntries(INVOICE_FIELDS.map(([key]) => [key, String(originalInvoice[key] ?? (key === "sellerTaxCode" ? finance.suppliers.find(supplier => supplier.id === initialRecipient.split(":")[1])?.version.taxCode ?? "" : ""))])) as Record<InvoiceField, string>);
  const [amounts, setAmounts] = useState<Record<string, string>>(() => Object.fromEntries((dossier?.actualSources ?? []).map(line => [line.versionId, line.originalRequestedAmount])));
  const [fileMode, setFileMode] = useState<"RETAIN" | "NEW">(source ? "RETAIN" : "NEW");
  const [fileSelectionVersion, setFileSelectionVersion] = useState(0);
  const [pickedFiles, setPickedFiles] = useState({ XML: false, PDF: false });
  const [signOpen, setSignOpen] = useState(false);
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const supplier = finance.suppliers.find(item => item.id === recipientKey.split(":")[1]);
  const bank = supplier?.accounts.find(account => account.recipientKey === recipientKey);
  const sourceTuple = dossier?.supplierSnapshots[0];
  const sourceChanged = !!source && (!sourceTuple || sourceTuple.recipientKey !== recipientKey || sourceTuple.frozenSupplierVersionId !== supplier?.version.id || sourceTuple.frozenBankVersionId !== bank?.bankVersionId);
  const sourceKey = JSON.stringify([recipientKey, supplier?.version.id, bank?.bankVersionId]);
  const [acknowledgedSource, setAcknowledgedSource] = useState<string | null>(null);
  const confirmedSourceChange = acknowledgedSource === sourceKey;
  const rows = eligible.filter(line => line.recipientKey === recipientKey);
  const selections = rows.flatMap(line => /^[1-9]\d*$/.test(amounts[line.versionId] ?? "") ? [{ stableLineId: line.stableLineId, versionId: line.versionId, approvalId: line.approvalId, approvalAttemptId: line.approvalAttemptId, amount: amounts[line.versionId] }] : []);
  const totalsValid = [invoice.netAmount, invoice.vatAmount, invoice.grossAmount].every(value => /^\d+$/.test(value));
  const invoiceBalanced = totalsValid && BigInt(invoice.netAmount) + BigInt(invoice.vatAmount) === BigInt(invoice.grossAmount) && BigInt(invoice.grossAmount) > BigInt(0);
  const allocationsBalanced = invoiceBalanced && selections.reduce((sum, line) => sum + BigInt(line.amount), BigInt(0)) === BigInt(invoice.grossAmount);
  const oldMetadataUnchanged = !!source && INVOICE_FIELDS.every(([key]) => invoice[key] === String(originalInvoice[key] ?? ""));
  const signature = useBoundSignature(JSON.stringify({ sourceId: source?.id, sourceVersion: source?.version, workspaceVersion: finance.version, title, explanation, recipientKey, sourceKey, confirmedSourceChange, selections, invoice, fileMode, pickedFiles }));
  const conditions = [!title.trim() && "Nhập tên hồ sơ", !supplier || !bank ? "Chọn NCC và tài khoản hiện hành" : false, bank?.verificationStatus !== "VERIFIED" && "Kế toán cần xác minh đúng phiên bản NCC và tài khoản", INVOICE_FIELDS.some(([key]) => !invoice[key].trim()) && "Nhập đủ thông tin hóa đơn", !invoiceBalanced && "Tổng gồm VAT phải bằng trước VAT cộng VAT và lớn hơn 0", !selections.length && "Chọn AC đã được DD duyệt", !allocationsBalanced && "Tổng phân bổ AC phải bằng tổng hóa đơn", selections.some(selection => !rows.find(line => line.versionId === selection.versionId)?.approved) && "Bỏ nguồn AC cũ không còn đủ điều kiện", fileMode === "NEW" && !pickedFiles.XML && !pickedFiles.PDF && "Chọn ít nhất một file XML hoặc PDF", fileMode === "RETAIN" && !oldMetadataUnchanged && "Đã sửa hóa đơn: chọn bộ file mới tương ứng", !!source && !explanation.trim() && "Nhập phản hồi và lý do thay thế", sourceChanged && !confirmedSourceChange && "Xác nhận phiên bản NCC / tài khoản mới"].filter(Boolean) as string[];
  const setInvoiceField = (key: InvoiceField, value: string) => { setInvoice(previous => ({ ...previous, [key]: value })); if (source) setFileMode("NEW"); };
  return <Panel className="space-y-5">
    <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="font-bold">{source ? "Bản thay thế ĐNTT NCC" : "ĐNTT sau AC"}</h3><p className="tf-ui-help">Chọn AC đã được duyệt, đối chiếu số phân bổ và hóa đơn VAT. Bản cũ và file gốc luôn được giữ trong lịch sử.</p></div>{!source && <Button variant="ghost" onClick={async () => { if (await confirmDiscardChanges()) onBack(); }}>ĐNTU trước AC</Button>}</div>
    {source && <Alert tone="info" title={`Thay thế hồ sơ #${source.id.slice(-8).toUpperCase()}`}>Mỗi thay đổi tạo bản mới có liên kết; không sửa đè số tiền, phân bổ, hóa đơn hoặc chữ ký của bản đã xét.</Alert>}
    {!eligible.length ? <Alert tone="warning" title="Chưa có AC đủ điều kiện">Cần AC đã được DD duyệt cho nguồn thanh toán NCC, cùng NCC và tài khoản được xác minh.</Alert> : <ActionForm finance={finance} command="VENDOR_PAYMENT" serverAction={vendorPaymentAction} confirmationPreview={finance.paymentSubmissionPreview} showSubmit={false} onSensitiveReset={signature.clear} onSuccess={onCreated}>
      <input type="hidden" name="recipientKey" value={recipientKey} /><input type="hidden" name="supplierVersionId" value={supplier?.version.id ?? ""} /><input type="hidden" name="bankVersionId" value={bank?.bankVersionId ?? ""} />
      <input type="hidden" name="acSelections" value={JSON.stringify(selections)} /><input type="hidden" name="idempotencyKey" value={`DNTT:${finance.project.id}:${idempotencyKey}`} />
      <input type="hidden" name="signatureData" value={signature.signatureData ?? ""} /><input type="hidden" name="signaturePin" value={signature.signaturePin ?? ""} />
      {source && <><input type="hidden" name="parentRequestId" value={source.id} /><input type="hidden" name="sourceVersion" value={source.version} /></>}
      <Input name="title" label="Tên hồ sơ" value={title} onChange={event => setTitle(event.target.value)} required />
      <Select label="NCC / tài khoản nhận tiền" value={recipientKey} onChange={event => { const key = event.target.value; setRecipientKey(key); setAmounts({}); setAcknowledgedSource(null); setPickedFiles({ XML: false, PDF: false }); setFileSelectionVersion(version => version + 1); setInvoiceField("sellerTaxCode", finance.suppliers.find(item => item.id === key.split(":")[1])?.version.taxCode ?? ""); }}><option value="">Chọn NCC</option>{recipients.map(key => { const owner = finance.suppliers.find(item => item.id === key.split(":")[1]); const account = owner?.accounts.find(item => item.recipientKey === key); return <option key={key} value={key}>{owner?.version.legalName ?? "NCC"} · {account?.bankName ?? "Tài khoản cũ"} •••• {account?.accountLast4 ?? ""}</option>; })}</Select>
      {sourceChanged && <label className="flex gap-2 rounded-lg border border-[var(--warning)] p-3 text-sm"><input name="sourceChangeConfirmed" type="checkbox" value="yes" checked={confirmedSourceChange} onChange={event => setAcknowledgedSource(event.target.checked ? sourceKey : null)} /><span>Tôi đã đối chiếu phiên bản NCC và tài khoản mới với hồ sơ nguồn.</span></label>}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{INVOICE_FIELDS.map(([key, label]) => <Input key={key} name={key} label={label} type={key === "issuedAt" ? "date" : "text"} inputMode={key.endsWith("Amount") ? "numeric" : undefined} value={invoice[key]} onChange={event => setInvoiceField(key, event.target.value)} required />)}</div>
      {source && <Select name="sourceFileMode" label="Bộ chứng từ của bản mới" value={fileMode} onChange={event => { setFileMode(event.target.value as "RETAIN" | "NEW"); setPickedFiles({ XML: false, PDF: false }); }}><option value="RETAIN" disabled={!oldMetadataUnchanged}>Giữ file gốc — thông tin hóa đơn không đổi</option><option value="NEW">Dùng bộ XML/PDF mới</option></Select>}
      {source && fileMode === "RETAIN" ? <p className="tf-ui-help">Giữ đúng các file đã lưu ở hồ sơ nguồn. Nếu sửa thông tin hóa đơn, phải tải bộ file mới tương ứng.</p> : <div key={fileSelectionVersion} className="grid gap-3 sm:grid-cols-2"><label className="text-sm">Hóa đơn XML<input className="mt-1 block w-full text-sm" type="file" name="invoiceXml" accept=".xml,application/xml,text/xml" onChange={event => setPickedFiles(previous => ({ ...previous, XML: !!event.target.files?.length }))} /></label><label className="text-sm">Hóa đơn PDF<input className="mt-1 block w-full text-sm" type="file" name="invoicePdf" accept=".pdf,application/pdf" onChange={event => setPickedFiles(previous => ({ ...previous, PDF: !!event.target.files?.length }))} /></label><p className="tf-ui-help sm:col-span-2">Bộ mới thay toàn bộ file của bản mới; file của bản cũ được giữ nguyên. Tối đa một file mỗi định dạng.</p></div>}
      <Table caption="Phân bổ hóa đơn vào đúng phiên bản AC đã duyệt" hideCaption><thead><tr><th>Số tiền áp dụng</th><th>Khoản AC / phiên bản</th><th>Nguồn IC</th><th>AC gồm VAT</th><th>Đang dùng</th></tr></thead><tbody>{rows.map(line => <tr key={line.versionId}><td><Input aria-label={`Số tiền áp dụng ${line.description} v${line.version}`} inputMode="numeric" value={amounts[line.versionId] ?? ""} onChange={event => setAmounts(previous => { const amount = event.target.value.replace(/\D/g, ""); const next = { ...previous, [line.versionId]: amount }; if (/^[1-9]\d*$/.test(amount)) for (const other of rows) if (other.stableLineId === line.stableLineId && other.versionId !== line.versionId) next[other.versionId] = ""; return next; })} />{amounts[line.versionId] && <Button size="sm" variant="ghost" onClick={() => setAmounts(previous => ({ ...previous, [line.versionId]: "" }))}>Bỏ khỏi bản mới</Button>}</td><td>{line.description} · v{line.version}{dossier?.actualSources?.some(old => old.versionId === line.versionId) ? " · Nguồn hồ sơ cũ" : ""}{!line.approved ? " · Không còn đủ điều kiện" : ""}</td><td>{line.icRevisionId ? (() => { const revision = finance.data.revisions.find(item => item.id === line.icRevisionId); return revision ? `IC-R${revision.number} · ${revision.lines.find(item => item.id === line.icLineId)?.description ?? "Khoản IC"}` : "Nguồn IC cũ cần đối chiếu"; })() : "Ngoài IC"}</td><td>{displayMoney(line.amount)}</td><td>{displayMoney(line.vendorInvoiceAppliedAmount)}</td></tr>)}</tbody></Table>
      {source && <Textarea name="explanation" label="Phản hồi và lý do thay thế" value={explanation} onChange={event => setExplanation(event.target.value)} required />}
      {!signature.signatureData && <p className="tf-ui-help">Cần ký xác nhận nội bộ trước khi trình hồ sơ.</p>}
      {signature.invalidated && <Alert tone="warning" title="Đã sửa sau khi ký, cần ký lại" />}
      {conditions.length > 0 && <ul className="list-disc pl-5 text-sm" aria-label="Điều kiện còn thiếu">{conditions.map(condition => <li key={condition}>{condition}</li>)}</ul>}
      <Alert tone="info" title="Một nghĩa vụ cho một hóa đơn">XML và PDF cùng một hóa đơn không tạo hai nghĩa vụ. Máy chủ kiểm tra lại nguồn, số tiền, phiên bản và file khi gửi.</Alert>
      <div className="tf-ui-actions tf-payment-submit-actions"><Button variant="secondary" onClick={() => setSignOpen(true)} disabled={conditions.length > 0}>{signature.signatureData ? "Ký lại" : "Ký xác nhận nội bộ"}</Button><VendorSubmit disabled={!signature.signatureData || conditions.length > 0} replacement={!!source} /></div>
    </ActionForm>}
    <SignaturePad open={signOpen} onClose={() => setSignOpen(false)} onConfirm={(data, pin) => { signature.sign(data, pin ?? ""); setSignOpen(false); }} title="Ký xác nhận nội bộ — ĐNTT NCC" />
  </Panel>;
}
function VendorSubmit({ disabled, replacement }: { disabled: boolean; replacement: boolean }) {
  const { pending } = useFormStatus();
  return <Button type="submit" disabled={pending || disabled}>{pending ? "Đang trình…" : replacement ? "Trình bản thay thế" : "Trình ĐNTT sau AC"}</Button>;
}
