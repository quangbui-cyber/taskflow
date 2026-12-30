"use client";

import { useRef, useState } from "react";
import { LockKeyhole, RotateCcw } from "lucide-react";
import { CORRECTION_CAPABILITY_LABELS, CORRECTION_STATE_LABELS, recipientDisplayName } from "@/lib/costflow/labels";
import ActionForm from "@/components/CostFlowActionForm";
import type { Finance } from "@/components/CostFlowPanel";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input, Select, Textarea } from "@/components/ui/Field";
import { Alert, Badge, Panel } from "@/components/ui/Presentation";
import { confirmDiscardChanges } from "@/lib/ui/useDirtyGuard";

export default function FinancialCloseModal({ finance, blockers, hasDossier, canRequest }: {
  finance: Finance;
  blockers: string[];
  hasDossier: boolean;
  canRequest: boolean;
}) {
  const settlementView = finance as Finance & { settlementCorrection?: {
    id: string;
    baseVersionId: string;
    baseVersionNumber: number;
    baseCanonicalHash: string;
    capabilities: string[];
    obligationIds: string[];
    reason: string;
    stage: string;
    status: string;
    terminalAt: string | null;
    managerDecision: string;
    correctionVersionId: string | null;
    recoveryRemaining: string;
    correctedPaymentState: string;
    approvalState: string;
    signingState: string;
    baseObligations: Array<{ id: string; recipientKey: string; amountDue: string; paidAmount: string }>;
  } | null; settlementDossier?: { versions: Array<{ obligations: Array<{ id: string; recipientKey: string; amountDue: string }> }> } | null };
  const correction = settlementView.settlementCorrection ?? null;
  const [open, setOpen] = useState(false);
  const [decisionRequestId, setDecisionRequestId] = useState<string | null>(null);
  const requestRoot = useRef<HTMLDivElement>(null);
  const decisionRoot = useRef<HTMLDivElement>(null);
  const requests = finance.financialCloseRequests ?? [];
  const decisionRequest = requests.find(item => item.id === decisionRequestId);
  const reopening = finance.data.closed;
  const command = reopening ? "REQUEST_REOPEN_PROJECT" : "REQUEST_CLOSE_PROJECT";
  const activeCorrection = !!correction && !correction.terminalAt;
  const closeBlocked = !reopening && (blockers.length > 0 || activeCorrection);
  const recipientOptions = [
    ...finance.users.map(person => ({ value: `USER:${person.id}`, label: person.name })),
    ...finance.suppliers.flatMap(supplier => supplier.accounts.map(account => ({ value: account.recipientKey, label: `${supplier.version.legalName} · ${account.bankName} •••• ${account.accountLast4}` }))),
    ...finance.data.beneficiaries.map(beneficiary => ({ value: `VENDOR:${beneficiary.id}`, label: beneficiary.name })),
  ];
  const recipientName = (key: string) => recipientDisplayName(key, new Map(finance.users.map(person => [person.id, person.name])), finance.data.beneficiaries, finance.suppliers);
  const correctionState = (code: string) => CORRECTION_STATE_LABELS[code] ?? "Chưa xác định";
  const requestableObligations = correction?.baseObligations ?? settlementView.settlementDossier?.versions[0]?.obligations.map(obligation => ({ ...obligation, paidAmount: "" })) ?? [];
  return <Panel className="space-y-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex items-start gap-2">{reopening ? <RotateCcw size={18} aria-hidden="true" /> : <LockKeyhole size={18} aria-hidden="true" />}<div><h3 className="font-bold">{reopening ? "Mở lại tài chính" : "Đóng tài chính"}</h3><p className="text-xs text-[var(--text-secondary)]">Yêu cầu và quyết định Quản lý là trục riêng; Task DONE hoặc ký không tự đóng tài chính.</p></div></div>
      <Badge tone={reopening ? "neutral" : closeBlocked ? "warning" : "success"}>{reopening ? "Tài chính đã đóng" : closeBlocked ? `${blockers.length} điều kiện chưa đạt` : "Đủ điều kiện gửi yêu cầu đóng tài chính"}</Badge>
    </div>
    {!reopening && closeBlocked && <Alert tone="danger" title="Chưa thể gửi yêu cầu đóng tài chính"><ul className="list-disc pl-5">{blockers.map(item => <li key={item}>{item}</li>)}{activeCorrection && <li>Vòng sửa quyết toán đang ở bước {correctionState(correction.stage)}; cần hoàn tất vòng điều chỉnh trước khi đóng.</li>}</ul></Alert>}
    {correction && <div className="space-y-3 rounded-[var(--radius-panel)] border border-[var(--border)] p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2"><strong>Vòng sửa quyết toán có phạm vi</strong><Badge tone={correction.terminalAt ? "neutral" : "warning"}>{correctionState(correction.terminalAt ? correction.status : correction.stage)}</Badge></div>
      <dl className="grid gap-2 sm:grid-cols-2">
        <div><dt className="text-xs text-[var(--text-secondary)]">Phiên bản nguồn</dt><dd>v{correction.baseVersionNumber}<details className="mt-1"><summary>Thông tin xác minh</summary><code className="break-all">{correction.baseCanonicalHash}</code></details></dd></div>
        <div><dt className="text-xs text-[var(--text-secondary)]">Quyết định Quản lý</dt><dd>{correctionState(correction.managerDecision)}</dd></div>
        <div><dt className="text-xs text-[var(--text-secondary)]">Phạm vi được yêu cầu</dt><dd>{correction.capabilities.map(code => CORRECTION_CAPABILITY_LABELS[code] ?? "Phạm vi chưa xác định").join(", ")}</dd></div>
        <div><dt className="text-xs text-[var(--text-secondary)]">Tiền còn phải thu hồi</dt><dd>{correction.recoveryRemaining} VND</dd></div>
        <div><dt className="text-xs text-[var(--text-secondary)]">Tiến độ chi lại sau điều chỉnh</dt><dd>{correctionState(correction.correctedPaymentState)}</dd></div>
        <div><dt className="text-xs text-[var(--text-secondary)]">Duyệt phiên bản mới</dt><dd>{correctionState(correction.approvalState)}</dd></div>
        <div><dt className="text-xs text-[var(--text-secondary)]">Ký xác nhận phiên bản mới</dt><dd>{correctionState(correction.signingState)}</dd></div>
        <div><dt className="text-xs text-[var(--text-secondary)]">Các trục không đổi ngầm</dt><dd>Tiền thực tế · dòng đã quyết toán · công việc · đóng tài chính</dd></div>
      </dl>
      {correction.stage === "APPROVED" && !correction.correctionVersionId && <ActionForm finance={finance} command="CREATE_REOPENED_SETTLEMENT_VERSION" label="Tạo phiên bản sửa trong phạm vi đã duyệt">
        <Select name="correctionObligationId" label="Nghĩa vụ nguồn cần sửa" required defaultValue="">
          <option value="" disabled>Chọn nghĩa vụ</option>
          {correction.baseObligations.map(obligation => <option key={obligation.id} value={obligation.id}>{recipientName(obligation.recipientKey)} · {obligation.amountDue} VND · đã chi {obligation.paidAmount}</option>)}
        </Select>
        <Select name="correctedRecipientKey" label="Người nhận đúng" defaultValue="">
          <option value="">Giữ người nhận hiện tại</option>
          {recipientOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </Select>
        <Input name="correctedAmount" label="Số tiền đúng (VND)" inputMode="numeric" pattern="[0-9]*" hint="Để trống nếu chỉ sửa người nhận." />
      </ActionForm>}
    </div>}
    <Button className="min-h-11" disabled={!canRequest || !hasDossier || closeBlocked} onClick={() => setOpen(true)}>{reopening ? "Gửi yêu cầu mở lại tài chính" : "Gửi yêu cầu đóng tài chính"}</Button>
    {requests.length > 0 && <div className="space-y-3"><h4 className="font-semibold">Yêu cầu đóng/mở tài chính</h4>{requests.map(item => <article key={item.id} className="space-y-2 rounded-[var(--radius-panel)] border border-[var(--border)] p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2"><strong>{item.action === "CLOSE" ? "Đề nghị đóng tài chính" : "Đề nghị mở lại tài chính"}</strong><Badge tone={item.decision === "APPROVE" ? "success" : "neutral"}>{item.decision === "APPROVE" ? "Đã chấp thuận" : item.decision === "RETURN" ? "Đã trả lại" : item.decision === "REJECT" ? "Đã từ chối" : "Chờ Quản lý quyết định"}</Badge></div>
      <p>{item.requestedByName} · {new Date(item.createdAt).toLocaleString("vi-VN")}</p><p>{item.reason}</p>
      {item.canDecide && <Button size="sm" onClick={() => setDecisionRequestId(item.id)}>Xem và quyết định</Button>}
      {!item.decision && item.expectedVersion !== finance.version && <p className="text-[var(--text-secondary)]">Yêu cầu thuộc phiên bản cũ. Cần lập yêu cầu mới sau khi đối soát lại.</p>}
    </article>)}</div>}
    <Dialog open={!!decisionRequest} onClose={async () => { if ((await confirmDiscardChanges(decisionRoot.current))) setDecisionRequestId(null); }} title={decisionRequest?.action === "CLOSE" ? "Quyết định đóng tài chính" : "Quyết định mở lại tài chính"} description="Quản lý được phân công quyết định trên đúng yêu cầu. Máy chủ kiểm tra lại phiên bản và điều kiện; lịch sử và tiền đã ghi được giữ nguyên.">
      <div ref={decisionRoot}>{decisionRequest?.canDecide && <ActionForm finance={finance} command="DECIDE_FINANCIAL_CLOSE" label="Xác nhận quyết định" onSuccess={() => setDecisionRequestId(null)}>
        <input type="hidden" name="closeRequestId" value={decisionRequest.id} />
        <p>{decisionRequest.requestedByName}: {decisionRequest.reason}</p>
        <Select name="decision" label="Quyết định" defaultValue="APPROVE"><option value="APPROVE">Chấp thuận</option><option value="RETURN">Trả lại</option><option value="REJECT">Từ chối</option></Select>
        <Textarea name="reason" label="Lý do quyết định" required />
      </ActionForm>}</div>
    </Dialog>
    <Dialog open={open} onClose={async () => { if ((await confirmDiscardChanges(requestRoot.current))) setOpen(false); }} title={reopening ? "Gửi yêu cầu mở lại tài chính" : "Gửi yêu cầu đóng tài chính"} description="Hệ thống sẽ kiểm tra lại quyền của bạn, phiên bản và điều kiện hồ sơ khi gửi.">
      {reopening && <Alert tone="warning" title="Chuẩn B02 — lịch sử không bị sửa">
        Mở lại bảo toàn 100% hồ sơ, dòng đã quyết toán, khóa, tiền, file xuất, chữ ký và mã băm cũ. Project luôn dùng một hồ sơ quyết toán ổn định. Quản lý sẽ duyệt phạm vi được sửa. Nếu cần sửa khoản đã chi, phải ghi nhận thu hồi tiền trước khi chi lại. Hồ sơ và giao dịch cũ được giữ trong lịch sử.
      </Alert>}
      {!reopening && <Alert tone="success" title="Đã thỏa mãn đầy đủ điều kiện đóng tài chính">Cả đối soát nội bộ và doanh thu khách hàng đã đạt điều kiện kỹ thuật tại lần tải trang này.</Alert>}
      <div ref={requestRoot} className="mt-4 [&_button]:min-h-11">
        <ActionForm finance={finance} command={command} label={reopening ? "Xác nhận gửi Quản lý duyệt mở lại" : "Xác nhận gửi Quản lý duyệt đóng"} onSuccess={() => setOpen(false)}>
          <Textarea name="reason" label={reopening ? "Lý do cần mở lại tài chính" : "Lý do / Giải trình đề nghị đóng tài chính"} required />
          {reopening && <fieldset className="space-y-2"><legend className="text-sm font-semibold">Phạm vi đề nghị điều chỉnh</legend>
            {[
              ["ADD_NEW_AC", "Thêm nguồn AC mới đã được DD duyệt"],
              ["CORRECT_RECIPIENT", "Sửa đúng người nhận"],
              ["CORRECT_AMOUNT", "Sửa đúng số tiền"],
              ["REPLACE_EVIDENCE", "Thay chứng từ của phiên bản mới"],
              ["RECOVER_CASH", "Thu hồi tiền đã chi sai trước khi chi lại"],
            ].map(([value, label], index) => <label key={value} className="flex min-h-11 items-center gap-3 rounded-[var(--radius-control)] border border-[var(--border)] px-3"><input type="checkbox" name="correctionCapability" value={value} defaultChecked={index === 0} /> <span>{label}</span></label>)}
          </fieldset>}
          {reopening && requestableObligations.length ? <fieldset className="space-y-2"><legend className="text-sm font-semibold">Dòng cũ xin phép sửa</legend>{requestableObligations.map(obligation => <label key={obligation.id} className="flex min-h-11 items-center gap-3 rounded-[var(--radius-control)] border border-[var(--border)] px-3"><input type="checkbox" name="correctionObligationId" value={obligation.id} /> <span>{recipientName(obligation.recipientKey)} · {obligation.amountDue} VND</span></label>)}</fieldset> : null}
        </ActionForm>
      </div>
    </Dialog>
  </Panel>;
}
