"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Alert, Badge, Panel } from "@/components/ui/Presentation";

export type IntakeRunView = {
  id: string; status: string;
  stage: "READING_SOURCE" | "STRUCTURING_DATA" | "VALIDATING" | "READY_FOR_REVIEW" | "NEEDS_INPUT" | "APPLIED" | "CANCELLED" | "FAILED";
  sourceKind: "TEXT" | "XLSX"; targetKind: string;
  progress: { completed: number; total: number };
  predecessorRunId: string | null; rerunReason: string | null; redactedAt: string | null; errorCode: string | null;
  canCancel: boolean; canReview: boolean; canApply: boolean; createdAt: string; summary?: unknown;
};

const labels: Record<IntakeRunView["stage"], string> = {
  READING_SOURCE: "Đang đọc nguồn", STRUCTURING_DATA: "Đang sắp xếp dữ liệu", VALIDATING: "Đang kiểm tra",
  READY_FOR_REVIEW: "Sẵn sàng kiểm tra", NEEDS_INPUT: "Cần bổ sung", APPLIED: "Đã chuyển dữ liệu",
  CANCELLED: "Đã hủy", FAILED: "Không thể xử lý",
};

export default function AiIntakeRunCard({ projectId, run, onRefresh, onReview }: {
  projectId: string; run: IntakeRunView; onRefresh: () => Promise<void>; onReview: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function cancel() {
    setPending(true); setError("");
    const response = await fetch(`/api/projects/${projectId}/costflow/intake-runs/${run.id}/cancel`, { method: "POST" });
    if (!response.ok) setError("Không thể dừng yêu cầu này.");
    await onRefresh(); setPending(false);
  }
  const reviewAction = run.stage === "CANCELLED" ? null : run.canReview ?
    <Button size="sm" onClick={onReview}>{run.stage === "NEEDS_INPUT" ? "Bổ sung dữ liệu" : "Mở rà soát"}</Button> : null;
  const active = ["READING_SOURCE", "STRUCTURING_DATA", "VALIDATING"].includes(run.stage);
  return <Panel className="ai-intake-run-card">
    <div className="ai-intake-run-heading"><div><strong>{run.sourceKind === "TEXT" ? "Dữ liệu đã dán" : "Tệp Excel"}</strong><p className="tf-ui-help tf-ai-tech">Run {run.id}</p></div>
      <Badge tone={run.stage === "FAILED" ? "danger" : run.stage === "NEEDS_INPUT" ? "warning" : run.stage === "APPLIED" ? "success" : "info"}>{labels[run.stage]}</Badge></div>
    <div role={active ? "status" : undefined} aria-live={active ? "polite" : undefined}><progress value={run.progress.completed} max={run.progress.total}
      aria-label={`${labels[run.stage]} ${run.progress.completed}/${run.progress.total}`} /><span className="tf-ui-help"> {run.progress.completed}/{run.progress.total} bước</span></div>
    {run.redactedAt && <Alert tone="warning" title="Nội dung chi tiết đã được lược bỏ">Danh tính kiểm toán, trạng thái và biên nhận vẫn được giữ.</Alert>}
    {error && <Alert tone="danger" title="Chưa thể dừng">{error}</Alert>}
    <div className="tf-ui-actions">{reviewAction}{run.canCancel && <Button variant="secondary" size="sm" onClick={() => void cancel()} loading={pending}>Dừng yêu cầu</Button>}
      {run.canApply && <span className="tf-ui-help">Có thể chuyển dữ liệu sau khi rà soát.</span>}</div>
  </Panel>;
}
