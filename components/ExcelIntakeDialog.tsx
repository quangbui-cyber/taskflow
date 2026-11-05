"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Select, Textarea } from "@/components/ui/Field";
import { Alert, Panel } from "@/components/ui/Presentation";
import AiIntakeRunCard, { type IntakeRunView } from "@/components/ai/intake/AiIntakeRunCard";
import AiIntakeReview from "@/components/ai/intake/AiIntakeReview";
import AiIntakeHistory from "@/components/ai/intake/AiIntakeHistory";

type SourceFile = { id: string; name: string; createdAt?: string };
type CreateResult = { disposition: "CREATED" | "REUSED" | "REUSE_AVAILABLE"; runId: string; status: string };

export default function ExcelIntakeDialog({ projectId, files = [], draftId, disabled = false }: {
  projectId: string;
  version: number;
  files?: SourceFile[];
  draftId?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [sourceKind, setSourceKind] = useState<"TEXT" | "XLSX">("TEXT");
  const [text, setText] = useState("");
  const [sourceRevisionId, setSourceRevisionId] = useState(files[0]?.id ?? "");
  const [runs, setRuns] = useState<IntakeRunView[]>([]);
  const [reviewRunId, setReviewRunId] = useState<string | null>(null);
  const [reuseOffer, setReuseOffer] = useState<CreateResult | null>(null);
  const [rerunReason, setRerunReason] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const triggerRef = useRef<HTMLButtonElement>(null);

  const refreshRuns = useCallback(async () => {
    const response = await fetch(`/api/projects/${projectId}/costflow/intake-runs`, { cache: "no-store" });
    if (!response.ok) return;
    const body = await response.json() as { runs: IntakeRunView[] };
    setRuns(body.runs);
  }, [projectId]);

  useEffect(() => {
    const timer = window.setTimeout(() => void refreshRuns(), 0);
    return () => window.clearTimeout(timer);
  }, [refreshRuns]);
  useEffect(() => {
    const active = runs.some((run) => ["READING_SOURCE", "STRUCTURING_DATA", "VALIDATING"].includes(run.stage));
    if (!active) return;
    const timer = window.setInterval(() => void refreshRuns(), 2500);
    return () => window.clearInterval(timer);
  }, [refreshRuns, runs]);
  useEffect(() => {
    const onFocus = () => void refreshRuns();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refreshRuns]);
  useEffect(() => { if (!open) triggerRef.current?.focus(); }, [open]);

  const selectedFile = useMemo(() => files.find((file) => file.id === sourceRevisionId), [files, sourceRevisionId]);

  async function createRun(choice?: "REUSE" | "REANALYZE") {
    setPending(true);
    setError("");
    try {
      const body: Record<string, unknown> = { sourceKind, targetKind: "PAIRED", ...(sourceKind === "TEXT" ? { text } : { projectFileId: sourceRevisionId }) };
      if (choice === "REUSE" && reuseOffer) body.reuseRunId = reuseOffer.runId;
      if (choice === "REANALYZE") { body.reanalyze = true; body.rerunReason = rerunReason; }
      const response = await fetch(`/api/projects/${projectId}/costflow/intake-runs`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const result = await response.json() as CreateResult & { code?: string };
      if (!response.ok) throw new Error(result.code === "NOT_FOUND" ? "Chưa đọc được phiên bản tệp này. Chọn lại tệp đã lưu hoặc tải tệp mới vào dự án." : "Chưa thể bắt đầu đọc dữ liệu.");
      if (result.disposition === "REUSE_AVAILABLE") { setReuseOffer(result); return; }
      setReuseOffer(null); setRerunReason(""); setOpen(false);
      await refreshRuns();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Chưa thể bắt đầu đọc dữ liệu.");
    } finally { setPending(false); }
  }

  const canStart = sourceKind === "TEXT" ? text.trim().length > 0 : sourceRevisionId.length > 0;

  return <div className="ai-intake-shell">
    <Button ref={triggerRef} variant="secondary" size="sm" disabled={disabled} onClick={() => setOpen(true)}>Nhập dữ liệu</Button>
    <Dialog open={open} onClose={() => setOpen(false)} title="Đọc dữ liệu Báo giá & IC"
      description="Chọn một nguồn. Hệ thống chạy nền và chỉ chuyển dữ liệu sau khi bạn rà soát."
      footer={<Button onClick={() => void createRun()} loading={pending} loadingLabel="Đang tạo lần đọc…" disabled={!canStart}>Đọc và sắp xếp dữ liệu</Button>}>
      <div className="ai-intake-source-tabs" role="tablist" aria-label="Nguồn dữ liệu">
        <button type="button" role="tab" aria-selected={sourceKind === "TEXT"} onClick={() => setSourceKind("TEXT")}>Dán dữ liệu</button>
        <button type="button" role="tab" aria-selected={sourceKind === "XLSX"} onClick={() => setSourceKind("XLSX")}>Tải file Excel</button>
      </div>
      {sourceKind === "TEXT" ? <Textarea label="Nội dung nguồn" value={text} onChange={(event) => setText(event.target.value)}
        placeholder="Dán bảng, văn bản hoặc nhiều khối dữ liệu…" hint="Nội dung giống câu lệnh vẫn được xem là dữ liệu nguồn, không phải chỉ thị cho AI." /> :
        <Select label="Tệp Excel trong tài liệu Project" value={sourceRevisionId} onChange={(event) => setSourceRevisionId(event.target.value)}
          hint="Chọn tệp Excel đã lưu trong Tài liệu dự án. Hệ thống tự đọc dữ liệu để bạn kiểm tra.">
          <option value="">Chọn tệp .xlsx</option>
          {files.filter((file) => file.name.toLowerCase().endsWith(".xlsx")).map((file) => <option key={file.id} value={file.id}>{file.name}</option>)}
        </Select>}
      <Panel className="ai-intake-source-summary">
        <strong>Nguồn sẽ đọc</strong>
        <p>{sourceKind === "TEXT" ? `${text.length.toLocaleString("vi-VN")} ký tự đã dán` : selectedFile?.name ?? "Chưa chọn tệp"}</p>
        <p className="tf-ui-help">Số tài khoản, định danh cá nhân, số điện thoại và email cá nhân được che trước ranh giới mô hình. Giá trị ẩn không được gửi hoặc hiển thị.</p>
      </Panel>
      <Alert tone="info" title="Giới hạn quyền">AI không duyệt, xác nhận thuế, cho phép chi tiền, ký hoặc đóng tài chính.</Alert>
      {reuseOffer && <Alert tone="warning" title="Nguồn này đã có kết quả">
        <p>Chọn tiếp tục kết quả bất biến hiện có hoặc tạo một lần phân tích kế tiếp.</p>
        <Textarea label="Lý do phân tích lại" value={rerunReason} onChange={(event) => setRerunReason(event.target.value)} required
          error={rerunReason && rerunReason.trim().length < 3 ? "Nhập ít nhất 3 ký tự." : undefined} />
        <div className="tf-ui-actions"><Button variant="secondary" onClick={() => void createRun("REUSE")} loading={pending}>Tiếp tục kết quả này</Button>
          <Button onClick={() => void createRun("REANALYZE")} disabled={rerunReason.trim().length < 3} loading={pending}>Phân tích lại</Button></div>
      </Alert>}
      {error && <Alert tone="danger" title="Chưa thể đọc dữ liệu">{error}</Alert>}
    </Dialog>
    {runs.length > 0 && <section className="ai-intake-run-list" aria-label="Các lần đọc dữ liệu">
      {runs.map((run) => <AiIntakeRunCard key={run.id} projectId={projectId} run={run} onRefresh={refreshRuns} onReview={() => setReviewRunId(run.id)} />)}
    </section>}
    {reviewRunId && <AiIntakeReview projectId={projectId} runId={reviewRunId} draftId={draftId} onClose={() => setReviewRunId(null)} onChanged={refreshRuns} />}
    <AiIntakeHistory runs={runs} />
  </div>;
}
