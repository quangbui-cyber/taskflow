"use client";

import { useCallback, useState } from "react";
import { Alert, EmptyState } from "@/components/ui/Presentation";
import { ModuleTabs } from "@/components/ui/ModuleUI";
import AiRunLauncher from "./AiRunLauncher";
import AiRunHistory, { type AiRunView } from "./AiRunHistory";
import AiReviewWorkspace from "./AiReviewWorkspace";
import AiFindingQueue from "./AiFindingQueue";
import AiAssistantWorkspace from "./AiAssistantWorkspace";

export type AiSourceOption = {
  id: string; name: string; kind: string; mimeType: string; version: string;
  hashPrefix: string | null; businessKey: string | null; createdAt: string;
};
type WorkspaceTab = "analysis" | "review" | "findings" | "assistant" | "history";

export default function ProjectAiWorkspace({ projectId, projectName, sources, providerEnabled }: {
  projectId: string; projectName: string; sources: AiSourceOption[]; providerEnabled: boolean;
}) {
  const [tab, setTab] = useState<WorkspaceTab>("analysis");
  const [selectedRun, setSelectedRun] = useState<AiRunView | null>(null);
  const [historyRevision, setHistoryRevision] = useState(0);
  const [accessRevoked, setAccessRevoked] = useState(false);
  const openRun = (run: AiRunView) => { setSelectedRun(run); setTab("review"); };
  const revoke = useCallback(() => { setAccessRevoked(true); setSelectedRun(null); }, []);
  if (accessRevoked) return <Alert tone="warning" title="Không còn quyền xem nội dung AI">
    <p>Nội dung đã được ẩn. Quay lại Project và tải lại quyền truy cập.</p>
  </Alert>;
  return <section aria-label="Không gian AI dự án" className="tf-ai-workspace mt-6 min-w-0 space-y-4">
    <Alert title="AI hỗ trợ rà soát dữ liệu"><p>AI chỉ hỗ trợ trích xuất, đối chiếu và dẫn nguồn. Kết quả này không phải phê duyệt, xác nhận thuế, quyền chi tiền, chữ ký hoặc đóng tài chính.</p></Alert>
    <ModuleTabs label="Mục AI" active={tab} onChange={(value) => setTab(value as WorkspaceTab)} tabs={[
      { id: "analysis", label: "Phân tích" },
      { id: "review", label: "Rà soát" },
      { id: "findings", label: "Cảnh báo" },
      { id: "assistant", label: "Trợ lý" },
      { id: "history", label: "Lịch sử AI" },
    ]} />
    {tab === "analysis" && <AiRunLauncher projectId={projectId} projectName={projectName} sources={sources}
      providerEnabled={providerEnabled} onRun={(run) => { setHistoryRevision((value) => value + 1); openRun(run); }} onAccessRevoked={revoke} />}
    {tab === "review" && (selectedRun
      ? <AiReviewWorkspace projectId={projectId} run={selectedRun} onAccessRevoked={revoke}
          onHistoryChange={() => setHistoryRevision((value) => value + 1)} />
      : <EmptyState title="Chưa chọn kết quả để rà soát" description="Chọn một run trong Lịch sử hoặc bắt đầu phân tích một nguồn." />)}
    {tab === "history" && <AiRunHistory projectId={projectId} revision={historyRevision} onSelect={openRun} onAccessRevoked={revoke} />}
    {tab === "findings" && <AiFindingQueue projectId={projectId} onAccessRevoked={revoke}
      onOpenRun={async (runId) => {
        const response = await fetch(`/api/projects/${projectId}/ai/runs/${runId}`, { cache: "no-store" });
        if ([401, 403, 404].includes(response.status)) { revoke(); return; }
        if (response.ok) openRun(await response.json() as AiRunView);
      }} />}
    {tab === "assistant" && <AiAssistantWorkspace scope={{ kind: "project", projectId, projectName }} />}
  </section>;
}
