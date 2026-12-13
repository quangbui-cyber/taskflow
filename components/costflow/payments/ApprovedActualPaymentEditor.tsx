"use client";
import { useState } from "react";
import type { Finance, Request } from "@/components/CostFlowPanel";
import type { PaymentActualSource } from "@/lib/costflow/paymentTypes";
import { paymentLineActualReferences, type ApprovedPaymentReference } from "@/lib/costflow/paymentResubmission";
import ActionForm from "@/components/CostFlowActionForm";
import { SignaturePad } from "@/components/SignaturePad";
import { Button } from "@/components/ui/Button";
import { Input, Select, Textarea } from "@/components/ui/Field";
import { Alert } from "@/components/ui/Presentation";
import { useBoundSignature } from "@/lib/ui/useBoundSignature";
import { displayMoney } from "@/lib/costflow/money";

const refFor = (line: PaymentActualSource): ApprovedPaymentReference => ({ stableLineId: line.stableLineId, versionId: line.versionId, approvalEventId: line.approvalId, approvalAttemptId: line.approvalAttemptId });
const matches = (line: PaymentActualSource, ref: ApprovedPaymentReference) => line.stableLineId === ref.stableLineId && line.versionId === ref.versionId && line.approvalId === ref.approvalEventId && line.approvalAttemptId === ref.approvalAttemptId;

export function ApprovedActualPaymentEditor({ finance, source, onCreated }: { finance: Finance; source?: Request; onCreated: () => void }) {
  const dossier = finance.paymentDossiers?.find(item => item.requestId === source?.id);
  const current: PaymentActualSource[] = (finance.actualCosts?.lines ?? []).filter(line => line.source === "normalized" && line.approvalState === "APPROVED"
    && line.recipientKey.startsWith("USER:") && line.versionId && line.approvalId && line.approvalAttemptId
    && ["EMPLOYEE_ADVANCE", "EMPLOYEE_OUT_OF_POCKET"].includes(line.fundingSource ?? "")
    && (!line.lockedByApplications || line.applications.every(application => application.requestId === source?.id)))
    .map(line => ({ stableLineId: line.stableLineId, versionId: line.versionId!, version: line.version!, approvalId: line.approvalId!, approvalAttemptId: line.approvalAttemptId!, description: line.description, recipientKey: line.recipientKey, fundingSource: line.fundingSource ?? "", amount: line.amount, approved: true, originalRequestedAmount: "", vendorInvoiceAppliedAmount: line.vendorInvoiceAppliedAmount }));
  const choices = [...new Map([...current, ...(dossier?.actualSources ?? [])].filter(line => line.recipientKey.startsWith("USER:") && ["EMPLOYEE_ADVANCE", "EMPLOYEE_OUT_OF_POCKET"].includes(line.fundingSource)).map(line => [line.versionId, line])).values()];
  const [recipientKey, setRecipientKey] = useState(source?.payload.recipientKey ?? "");
  const [title, setTitle] = useState(source?.title ?? "");
  const [refs, setRefs] = useState<ApprovedPaymentReference[]>(() => dossier?.lines.flatMap(line => paymentLineActualReferences(line.sourceSnapshot).map(ref => ({ stableLineId: ref.stableLineId || dossier.actualSources?.find(item => item.versionId === ref.versionId)?.stableLineId || "", versionId: ref.versionId, approvalEventId: ref.approvalId, approvalAttemptId: ref.approvalAttemptId }))) ?? []);
  const [advances, setAdvances] = useState<Record<string, string>>(() => Object.fromEntries((dossier?.advanceSources ?? source?.payload.selectedAdvanceSources ?? []).map(row => [row.advanceLineId, row.selectedAmount])));
  const [revisionId, setRevisionId] = useState(source?.payload.revisionId ?? finance.data.revisions.find(revision => revision.effective)?.id ?? "");
  const [explanation, setExplanation] = useState("");
  const [signOpen, setSignOpen] = useState(false);
  const selected = choices.filter(line => line.approved && line.recipientKey === recipientKey && refs.some(ref => matches(line, ref)));
  const needsAdvance = selected.some(line => line.fundingSource === "EMPLOYEE_ADVANCE");
  const selectedAdvances = needsAdvance ? Object.entries(advances).filter(([, value]) => /^[1-9]\d*$/.test(value)).map(([advanceLineId, selectedAmount]) => ({ advanceLineId, selectedAmount })) : [];
  const revision = finance.data.revisions.find(item => item.id === revisionId);
  const binding = useBoundSignature(JSON.stringify({ sourceId: source?.id, sourceVersion: source?.version, workspaceVersion: finance.version, title, recipientKey, refs, selectedAdvances, revisionId, explanation }));
  const advanceSources = finance.paymentDossiers?.filter(item => item.kind === "ADVANCE" && item.state === "APPROVED").flatMap(item => item.lines.filter(line => line.recipientKey === recipientKey).map(line => ({ ...line, requestId: item.requestId }))) ?? [];
  const unavailableRefs = refs.filter(ref => !selected.some(line => matches(line, ref)));
  const missingAdvances = selectedAdvances.some(selection => !advanceSources.some(line => line.id === selection.advanceLineId));
  const prerequisites = [!title.trim() && "Nhập tên hồ sơ", !recipientKey && "Chọn nhân sự", !!recipientKey && !finance.project.members.some(member => `USER:${member.userId}` === recipientKey) && "Chọn nhân sự đang thuộc dự án", !selected.length && "Chọn AC đã được DD duyệt", unavailableRefs.length > 0 && "Bỏ nguồn AC không còn khả dụng rồi chọn rõ nguồn cho bản mới", needsAdvance && !selectedAdvances.length && "Chọn rõ khoản tạm ứng và số tiền áp dụng", missingAdvances && "Nguồn tạm ứng cũ không còn đủ điều kiện", !revision?.effective && "Chọn rõ IC căn cứ đang có hiệu lực", !!source && !explanation.trim() && "Nhập phản hồi cho hồ sơ bị trả", !binding.signatureData && "Ký xác nhận nội bộ"].filter(Boolean) as string[];
  return <ActionForm confirmationPreview={finance.paymentSubmissionPreview} finance={finance} command="CREATE_REQUEST" showSubmit={false} onSensitiveReset={binding.clear} onSuccess={onCreated}>
    <h3 className="font-semibold">{source ? "Bản thay thế hồ sơ hoàn ứng / tự chi" : "Đối soát tạm ứng / Hoàn khoản nhân sự tự chi"}</h3>
    <p className="tf-ui-help">Chọn đúng phiên bản AC và nguồn tạm ứng. Máy chủ tính lại số tiền hoàn hoặc chi thêm; không tự chọn nguồn theo thứ tự.</p>
    {source && <Alert tone="info" title={`Thay thế hồ sơ #${source.id.slice(-8).toUpperCase()}`}>Bản cũ, chứng từ, lần duyệt và mã phân bổ cũ được giữ trong lịch sử. Bản mới trình lại từ đầu và cần chữ ký mới.</Alert>}
    <input type="hidden" name="kind" value="REIMBURSEMENT" /><input type="hidden" name="revisionId" value={revisionId} />
    {source && <><input type="hidden" name="parentRequestId" value={source.id} /><input type="hidden" name="sourceVersion" value={source.version} /></>}
    <input type="hidden" name="acLineRefs" value={JSON.stringify(refs)} /><input type="hidden" name="selectedAdvances" value={selectedAdvances.length ? JSON.stringify(selectedAdvances) : ""} />
    <input type="hidden" name="signatureData" value={binding.signatureData ?? ""} /><input type="hidden" name="signaturePin" value={binding.signaturePin ?? ""} />
    <Input label="Tên hồ sơ" name="title" value={title} onChange={event => setTitle(event.target.value)} required />
    <Select label="IC căn cứ" value={revisionId} onChange={event => setRevisionId(event.target.value)} required><option value="">Chọn IC căn cứ</option>{finance.data.revisions.filter(item => item.effective || item.id === revisionId).map(item => <option key={item.id} value={item.id}>IC-R{item.number} · {item.effective ? "Có hiệu lực" : "Nguồn cũ — cần chọn lại"}</option>)}</Select>
    <Select label="Nhân sự được đối soát" name="recipientKey" value={recipientKey} onChange={event => { setRecipientKey(event.target.value); setRefs([]); setAdvances({}); }} required><option value="">Chọn nhân sự</option>{[...new Set(choices.map(line => line.recipientKey))].map(key => <option key={key} value={key}>{finance.users.find(user => `USER:${user.id}` === key)?.name ?? "Nhân sự"}</option>)}</Select>
    <fieldset className="space-y-2"><legend>Khoản AC và phiên bản đã duyệt</legend>{choices.filter(line => line.recipientKey === recipientKey).map(line => {
      const checked = refs.some(ref => matches(line, ref));
      const original = dossier?.actualSources?.some(old => old.versionId === line.versionId);
      return <label key={line.versionId} className="flex gap-2 text-sm"><input type="checkbox" checked={checked} disabled={!line.approved && !checked} onChange={event => setRefs(previous => event.target.checked ? [...previous.filter(ref => ref.stableLineId !== line.stableLineId), refFor(line)] : previous.filter(ref => !matches(line, ref)))} /><span>{line.description} · v{line.version} · {displayMoney(line.amount)} · {original ? "Nguồn hồ sơ cũ" : "Nguồn được chọn mới"}{!line.approved && " · Không còn đủ điều kiện"}</span></label>;
    })}</fieldset>
    {unavailableRefs.length > 0 && <Button variant="secondary" onClick={() => setRefs(previous => previous.filter(ref => !unavailableRefs.includes(ref)))}>Bỏ {unavailableRefs.length} nguồn cũ không khả dụng</Button>}
    {needsAdvance && <fieldset className="space-y-2"><legend>Khoản tạm ứng đã chi và số tiền áp dụng</legend>{advanceSources.map(line => <Input key={line.id} label={line.description} inputMode="numeric" value={advances[line.id] ?? ""} onChange={event => setAdvances(previous => ({ ...previous, [line.id]: event.target.value.replace(/\D/g, "") }))} hint="Đối chiếu số đã chi và phân bổ đang sử dụng trước khi lưu." />)}</fieldset>}
    {missingAdvances && <Button variant="secondary" onClick={() => setAdvances(previous => Object.fromEntries(Object.entries(previous).filter(([id]) => advanceSources.some(line => line.id === id))))}>Bỏ nguồn tạm ứng cũ không còn khả dụng</Button>}
    <Textarea label={source ? "Phản hồi và lý do thay đổi" : "Giải trình"} name="explanation" value={explanation} onChange={event => setExplanation(event.target.value)} required={!!source} />
    {binding.invalidated && <Alert tone="warning" title="Đã sửa sau khi ký, cần ký lại" />}
    {prerequisites.length > 0 && <ul className="list-disc pl-5 text-sm" aria-label="Điều kiện còn thiếu">{prerequisites.map(item => <li key={item}>{item}</li>)}</ul>}
    <div className="tf-ui-actions tf-payment-submit-actions"><Button variant="secondary" onClick={() => setSignOpen(true)}>Ký xác nhận nội bộ</Button><Button type="submit" disabled={prerequisites.length > 0}>{source ? "Trình bản thay thế" : "Gửi duyệt hồ sơ"}</Button></div>
    <SignaturePad open={signOpen} onClose={() => setSignOpen(false)} onConfirm={(data, pin) => { binding.sign(data, pin ?? ""); setSignOpen(false); }} title="Ký xác nhận nội bộ hồ sơ hoàn ứng" />
  </ActionForm>;
}
