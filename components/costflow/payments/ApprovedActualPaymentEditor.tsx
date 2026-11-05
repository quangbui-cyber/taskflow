"use client";
import { useState } from "react";
import type { Finance, Request } from "@/components/CostFlowPanel";
import ActionForm from "@/components/CostFlowActionForm";
import { SignaturePad } from "@/components/SignaturePad";
import { Button } from "@/components/ui/Button";
import { Input, Select, Textarea } from "@/components/ui/Field";
import { Alert } from "@/components/ui/Presentation";
import { useBoundSignature } from "@/lib/ui/useBoundSignature";
import { displayMoney } from "@/lib/costflow/money";

/** Uses CREATE_REQUEST's existing exact AC/selected-advance authority path. */
export function ApprovedActualPaymentEditor({ finance, source, onCreated }: { finance: Finance; source?: Request; onCreated: () => void }) {
  const eligible = finance.actualCosts?.lines.filter(line => line.source === "normalized" && line.approvalState === "APPROVED"
    && line.recipientKey.startsWith("USER:") && line.versionId && line.approvalId && line.approvalAttemptId
    && ["EMPLOYEE_ADVANCE", "EMPLOYEE_OUT_OF_POCKET"].includes(line.fundingSource ?? "")
    && (!line.lockedByApplications || line.applications.every(a => a.requestId === source?.id))) ?? [];
  const [recipientKey, setRecipientKey] = useState(source?.payload.recipientKey ?? "");
  const [title, setTitle] = useState(source?.title ?? "");
  const [selectedIds, setSelectedIds] = useState<string[]>(source?.payload.expenseIds ?? []);
  const [advances, setAdvances] = useState<Record<string, string>>({});
  const [signOpen, setSignOpen] = useState(false);
  const selected = eligible.filter(line => selectedIds.includes(line.stableLineId) && line.recipientKey === recipientKey);
  const acLineRefs = selected.map(line => ({ stableLineId: line.stableLineId, versionId: line.versionId!, approvalEventId: line.approvalId!, approvalAttemptId: line.approvalAttemptId! }));
  const needsAdvance = selected.some(line => line.fundingSource === "EMPLOYEE_ADVANCE");
  const selectedAdvances = needsAdvance ? Object.entries(advances).filter(([, value]) => /^[1-9]\d*$/.test(value)).map(([advanceLineId, selectedAmount]) => ({ advanceLineId, selectedAmount })) : [];
  const revision = source?.payload.revisionId ? finance.data.revisions.find(r => r.id === source.payload.revisionId) : finance.data.revisions.find(r => r.effective);
  const [explanation, setExplanation] = useState(source?.payload.explanation ?? "");
  const binding = useBoundSignature(JSON.stringify({ title, recipientKey, acLineRefs, selectedAdvances, revisionId: revision?.id, explanation }));
  const advanceSources = finance.paymentDossiers?.filter(d => d.kind === "ADVANCE" && d.state === "APPROVED").flatMap(d => d.lines.filter(line => line.recipientKey === recipientKey).map(line => ({ ...line, requestId: d.requestId }))) ?? [];
  const sourceIdsUnavailable = !!source && (source.payload.expenseIds ?? []).some(id => !eligible.some(line => line.stableLineId === id));
  const prerequisites = [!title.trim() && "Nhập tên hồ sơ", !recipientKey && "Chọn nhân sự", !selected.length && "Chọn AC đã được DD duyệt", needsAdvance && !selectedAdvances.length && "Chọn rõ khoản tạm ứng và số tiền áp dụng", !revision?.effective && "IC căn cứ không còn hiệu lực; cần đối chiếu lại nguồn", sourceIdsUnavailable && "Nguồn AC của hồ sơ cũ đã thay đổi; đối chiếu trước khi trình lại", !binding.signatureData && "Ký xác nhận nội bộ"].filter(Boolean) as string[];
  return <ActionForm confirmationPreview={finance.paymentSubmissionPreview} finance={finance} command="CREATE_REQUEST" showSubmit={false} onSensitiveReset={binding.clear} onSuccess={onCreated}>
    <h3 className="font-semibold">Đối soát tạm ứng / Hoàn khoản nhân sự tự chi</h3>
    <p className="tf-ui-help">Chọn nhân sự rồi chọn đúng AC đã duyệt. Khoản tự chi không dùng nguồn tạm ứng; số phải hoàn hoặc chi thêm do máy chủ tính lại.</p>
    <input type="hidden" name="kind" value="REIMBURSEMENT" />
    <input type="hidden" name="revisionId" value={revision?.id ?? ""} />
    {source && <input type="hidden" name="parentRequestId" value={source.id} />}
    <input type="hidden" name="acLineRefs" value={JSON.stringify(acLineRefs)} />
    {selectedAdvances.length > 0 && <input type="hidden" name="selectedAdvances" value={JSON.stringify(selectedAdvances)} />}
    <input type="hidden" name="signatureData" value={binding.signatureData ?? ""} /><input type="hidden" name="signaturePin" value={binding.signaturePin ?? ""} />
    <Input label="Tên hồ sơ" name="title" value={title} onChange={e => setTitle(e.target.value)} required />
    <Select label="Nhân sự được đối soát" name="recipientKey" value={recipientKey} onChange={e => { setRecipientKey(e.target.value); setSelectedIds([]); setAdvances({}); }} required>
      <option value="">Chọn nhân sự</option>{[...new Set(eligible.map(line => line.recipientKey))].map(key => <option key={key} value={key}>{finance.users.find(u => `USER:${u.id}` === key)?.name ?? "Nhân sự"}</option>)}
    </Select>
    <fieldset className="space-y-2"><legend>Khoản AC đã duyệt</legend>{eligible.filter(line => line.recipientKey === recipientKey).map(line => <label key={line.id} className="flex gap-2 text-sm"><input type="checkbox" checked={selectedIds.includes(line.stableLineId)} onChange={e => setSelectedIds(ids => e.target.checked ? [...ids, line.stableLineId] : ids.filter(id => id !== line.stableLineId))} /><span>{line.description} · {displayMoney(line.amount)} · {line.fundingSource === "EMPLOYEE_ADVANCE" ? "Có tạm ứng" : "Nhân sự tự chi"}</span></label>)}</fieldset>
    {needsAdvance && <fieldset className="space-y-2"><legend>Chọn khoản tạm ứng đã chi</legend>{advanceSources.map(line => <Input key={line.id} label={line.description} inputMode="numeric" value={advances[line.id] ?? ""} onChange={e => setAdvances(current => ({ ...current, [line.id]: e.target.value.replace(/\D/g, "") }))} hint="Nhập số tiền áp dụng. Máy chủ đối chiếu tiền đã chi và phần đã sử dụng trước khi lưu." />)}</fieldset>}
    <Textarea label="Giải trình / phản hồi khi trình lại" name="explanation" value={explanation} onChange={e => setExplanation(e.target.value)} required={!!source} />
    {binding.invalidated && <Alert tone="warning" title="Đã sửa sau khi ký, cần ký lại" />}
    {prerequisites.length > 0 && <ul className="list-disc pl-5 text-sm" aria-label="Điều kiện còn thiếu">{prerequisites.map(text => <li key={text}>{text}</li>)}</ul>}
    <div className="flex flex-wrap justify-end gap-2"><Button variant="secondary" onClick={() => setSignOpen(true)}>Ký xác nhận nội bộ</Button><Button type="submit" disabled={prerequisites.length > 0}>Gửi duyệt hồ sơ</Button></div>
    <SignaturePad open={signOpen} onClose={() => setSignOpen(false)} onConfirm={(data, pin) => { binding.sign(data, pin ?? ""); setSignOpen(false); }} title="Ký xác nhận nội bộ hồ sơ hoàn ứng" />
  </ActionForm>;
}
