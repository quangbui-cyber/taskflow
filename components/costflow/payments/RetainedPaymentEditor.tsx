"use client";
import { useState } from "react";
import type { Finance, Request } from "@/components/CostFlowPanel";
import ActionForm from "@/components/CostFlowActionForm";
import { SignaturePad } from "@/components/SignaturePad";
import { Button } from "@/components/ui/Button";
import { Input, Textarea } from "@/components/ui/Field";
import { Alert } from "@/components/ui/Presentation";
import { useBoundSignature } from "@/lib/ui/useBoundSignature";
import { displayMoney } from "@/lib/costflow/money";

export function RetainedPaymentEditor({ finance, source, onCreated }: { finance: Finance; source: Request; onCreated: () => void }) {
  const [title, setTitle] = useState(source.title);
  const [response, setResponse] = useState("");
  const [signOpen, setSignOpen] = useState(false);
  const dossier = finance.paymentDossiers?.find(dossier => dossier.requestId === source.id);
  const binding = useBoundSignature(JSON.stringify({ sourceId: source.id, sourceVersion: source.version, title, response }));
  const successor = finance.requests.find(request => request.parentId === source.id && !["DRAFT", "WITHDRAWN", "CANCELLED"].includes(request.state));
  if (!dossier || successor) return <Alert tone="warning" title={successor ? "Hồ sơ đã có bản trình lại" : "Hồ sơ cũ thiếu nguồn đối soát"}>{successor ? "Mở bản sửa mới nhất trong danh sách hồ sơ để tiếp tục." : "Cần kiểm tra hồ sơ và chứng từ nguồn trước khi trình lại."}</Alert>;
  return <ActionForm finance={finance} command="RESUBMIT_RETAINED_PAYMENT" confirmationPreview={finance.paymentSubmissionPreview} showSubmit={false} onSensitiveReset={binding.clear} onSuccess={onCreated}>
    <h3 className="font-semibold">Phản hồi và trình lại hồ sơ</h3>
    <p className="tf-ui-help">Giữ nguyên khoản AC, số tiền, người nhận, phân bổ tạm ứng và chứng từ của hồ sơ nguồn. Nếu cần thay đổi các khoản này, hãy đối soát hồ sơ trước khi gửi.</p>
    <input type="hidden" name="parentRequestId" value={source.id} />
    <input type="hidden" name="sourceVersion" value={source.version} />
    <input type="hidden" name="signatureData" value={binding.signatureData ?? ""} />
    <input type="hidden" name="signaturePin" value={binding.signaturePin ?? ""} />
    <ul className="space-y-2 text-sm" aria-label="Khoản tiền và nguồn được giữ nguyên">{dossier.lines.map(line => <li key={line.id}>{line.description} · {displayMoney(line.amount)}</li>)}</ul>
    <Input name="title" label="Tên hồ sơ" required value={title} onChange={event => setTitle(event.target.value)} />
    <Textarea name="explanation" label="Phản hồi nội dung được yêu cầu sửa" required value={response} onChange={event => setResponse(event.target.value)} />
    {binding.invalidated && <Alert tone="warning" title="Đã sửa sau khi ký, cần ký lại" />}
    <div className="flex flex-wrap justify-end gap-2"><Button variant="secondary" onClick={() => setSignOpen(true)}>Ký xác nhận nội bộ</Button><Button type="submit" disabled={!title.trim() || !response.trim() || !binding.signatureData}>Trình lại hồ sơ</Button></div>
    <SignaturePad open={signOpen} onClose={() => setSignOpen(false)} onConfirm={(data, pin) => { binding.sign(data, pin ?? ""); setSignOpen(false); }} title="Ký xác nhận nội bộ bản trình lại" />
  </ActionForm>;
}
