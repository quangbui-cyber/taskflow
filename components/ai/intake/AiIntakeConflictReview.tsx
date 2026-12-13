"use client";

import { Button } from "@/components/ui/Button";

export type ConflictGroup = "IDENTITY" | "STRUCTURE" | "QUANTITY_DAYS" | "PRICE" | "VAT" | "NOTES";
export type MergeChoice = "KEEP_CURRENT" | "USE_INCOMING";
export type IntakeConflict = {
  conflictId: string; field: string; group: ConflictGroup; currentValue: string; incomingValue: string;
};
export type ConflictDecisionGroup = { group: ConflictGroup; decision: MergeChoice; conflicts: { conflictId: string; decision: MergeChoice }[] };

const groupLabels: Record<ConflictGroup, string> = {
  IDENTITY: "Danh tính", STRUCTURE: "Cấu trúc", QUANTITY_DAYS: "Số lượng / ngày",
  PRICE: "Đơn giá", VAT: "VAT", NOTES: "Ghi chú",
};

export default function AiIntakeConflictReview({ conflicts, decisions, onChange }: {
  conflicts: IntakeConflict[]; decisions: Record<string, MergeChoice>; onChange: (next: Record<string, MergeChoice>) => void;
}) {
  const groups = Object.entries(groupLabels) as [ConflictGroup, string][];
  const setGroup = (group: ConflictGroup, decision: MergeChoice) => onChange({ ...decisions,
    ...Object.fromEntries(conflicts.filter((item) => item.group === group).map((item) => [item.conflictId, decision])) });
  return <section className="ai-intake-conflicts" aria-labelledby="ai-intake-conflicts-title">
    <h3 id="ai-intake-conflicts-title" className="tf-ui-heading">So sánh với bản nháp hiện có</h3>
    {groups.map(([group, label]) => {
      const items = conflicts.filter((item) => item.group === group);
      if (!items.length) return null;
      return <fieldset key={group} className="ai-intake-conflict-group"><legend>{label}</legend>
        <div className="tf-ui-actions"><Button variant="secondary" size="sm" onClick={() => setGroup(group, "KEEP_CURRENT")}>Giữ tất cả hiện có</Button>
          <Button variant="secondary" size="sm" onClick={() => setGroup(group, "USE_INCOMING")}>Dùng tất cả từ nguồn mới</Button></div>
        {items.map((item) => <div key={item.conflictId} className="ai-intake-conflict-row">
          <strong>{item.field}</strong><span>Hiện có: {item.currentValue || "—"}</span><span>Nguồn mới: {item.incomingValue || "—"}</span>
          <label><input type="radio" name={item.conflictId} checked={(decisions[item.conflictId] ?? "KEEP_CURRENT") === "KEEP_CURRENT"}
            onChange={() => onChange({ ...decisions, [item.conflictId]: "KEEP_CURRENT" })} /> Giữ giá trị hiện có</label>
          <label><input type="radio" name={item.conflictId} checked={decisions[item.conflictId] === "USE_INCOMING"}
            onChange={() => onChange({ ...decisions, [item.conflictId]: "USE_INCOMING" })} /> Dùng giá trị từ nguồn mới</label>
        </div>)}
      </fieldset>;
    })}
  </section>;
}

export function conflictDecisionGroups(conflicts: IntakeConflict[], decisions: Record<string, MergeChoice>): ConflictDecisionGroup[] {
  return (Object.keys(groupLabels) as ConflictGroup[]).map((group) => {
    const items = conflicts.filter((item) => item.group === group);
    return { group, decision: "KEEP_CURRENT" as const,
      conflicts: items.map((item) => ({ conflictId: item.conflictId, decision: decisions[item.conflictId] ?? "KEEP_CURRENT" })) };
  });
}
