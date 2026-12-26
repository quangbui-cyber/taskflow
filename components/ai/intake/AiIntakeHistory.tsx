import { Table } from "@/components/ui/Presentation";
import type { IntakeRunView } from "./AiIntakeRunCard";

type MaterialDiff = { rowsAdded?: number; rowsChanged?: number; moneyDelta?: string; warningsResolved?: number };

export default function AiIntakeHistory({ runs }: { runs: IntakeRunView[] }) {
  if (!runs.length) return null;
  return <section className="ai-intake-history" aria-labelledby="ai-intake-history-title">
    <h3 id="ai-intake-history-title" className="tf-ui-heading">Lịch sử đọc và chuyển dữ liệu</h3>
    <Table caption="Lịch sử các lần đọc dữ liệu" className="ai-intake-responsive-table"><thead><tr>
      <th scope="col">Run</th><th scope="col">Quan hệ</th><th scope="col">Trạng thái</th><th scope="col">Thay đổi chính</th>
    </tr></thead><tbody>{runs.map((run) => {
      const summary = run.summary && typeof run.summary === "object" ? run.summary as Record<string, unknown> : {};
      const diff = (summary.lastMaterialDiff ?? {}) as MaterialDiff;
      return <tr key={run.id}><th scope="row" className="tf-ai-tech">{run.id}</th>
        <td>{run.predecessorRunId ? <>Kế tiếp <span className="tf-ai-tech">{run.predecessorRunId}</span></> : "Lần đầu"}</td>
        <td>{run.stage}{run.redactedAt && <span className="block tf-ui-help">Đã lược bỏ nội dung chi tiết</span>}</td>
        <td>{diff.rowsAdded === undefined ? "Chưa có thay đổi áp dụng" : `+${diff.rowsAdded} dòng · ${diff.rowsChanged ?? 0} dòng sửa · Δ ${diff.moneyDelta ?? "0"} · ${diff.warningsResolved ?? 0} cảnh báo xử lý`}</td>
      </tr>;
    })}</tbody></Table>
  </section>;
}
