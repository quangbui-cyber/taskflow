"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input, Textarea } from "@/components/ui/Field";
import { Alert, Badge, Table } from "@/components/ui/Presentation";
import AiIntakeConflictReview, { conflictDecisionGroups, type IntakeConflict, type MergeChoice } from "./AiIntakeConflictReview";

type Locator = { sheet: string; cellRange: string } | { blockId: string; lineStart: number; lineEnd: number; charStart: number; charEnd: number };
type CandidateField = { value: string | null; origin: string; locators: Locator[]; confidence?: number; formula?: { resultKind: "CACHED" | "SAFE_EVALUATED" | "UNSUPPORTED" | "HIDDEN_DEPENDENCY" } | null };
type CandidateRow = { candidateRowId: string; rowType: string; fields: Record<string, CandidateField> };
type Warning = { warningId: string; code: string; group: string; message: string; decision?: string | null };
type Review = { reviewVersion: number; summary: { rowCount: number; blockerCount: number; warningCount: number; unclassifiedCount: number };
  blockers: { blockerId: string; message: string; candidateRowId?: string; field?: string; locators: Locator[] }[];
  warnings: Warning[]; formulaWarnings: Warning[]; unclassified: { unclassifiedId: string; reason: string; locators: Locator[]; maskedContent: string }[];
  rows: CandidateRow[]; validRowsCollapsed: true; canApply: boolean };
type Diff = { workspaceVersion: number; draftVersion: number; reviewVersion: number; conflicts: IntakeConflict[];
  unresolvedRows: { candidateRowId: string; suggestedCurrentRowId: string }[]; canApply: boolean };

type RowResolution = { candidateRowId: string; resolution: "SAME" | "NEW"; currentRowId: string | null };

const locatorText = (locator: Locator) => "sheet" in locator ? `${locator.sheet}!${locator.cellRange}` : `${locator.blockId} · dòng ${locator.lineStart}–${locator.lineEnd}`;

export default function AiIntakeReview({ projectId, runId, draftId, onClose, onChanged }: {
  projectId: string; runId: string; draftId?: string; onClose: () => void; onChanged: () => Promise<void>;
}) {
  const [review, setReview] = useState<Review | null>(null);
  const [diff, setDiff] = useState<Diff | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [warningReasons, setWarningReasons] = useState<Record<string, string>>({});
  const [decisions, setDecisions] = useState<Record<string, MergeChoice>>({});
  const [blockModes, setBlockModes] = useState<Record<string, "ROW" | "NOT_DATA">>({});
  const [blockNames, setBlockNames] = useState<Record<string, string>>({});
  const [blockDescriptions, setBlockDescriptions] = useState<Record<string, string>>({});
  const [blockReasons, setBlockReasons] = useState<Record<string, string>>({});
  const [rowResolutions, setRowResolutions] = useState<Record<string, RowResolution>>({});
  const [sourceDetail, setSourceDetail] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const errorRef = useRef<HTMLDivElement>(null);
  const composing = useRef(false);

  const load = useCallback(async () => {
    const response = await fetch(`/api/projects/${projectId}/costflow/intake-runs/${runId}/review`, { cache: "no-store" });
    if (!response.ok) { setError("Không thể mở dữ liệu rà soát."); return; }
    const next = await response.json() as Review; setReview(next);
    if (draftId) {
      const diffResponse = await fetch(`/api/projects/${projectId}/costflow/intake-runs/${runId}/diff?draftId=${encodeURIComponent(draftId)}`, { cache: "no-store" });
      if (diffResponse.ok) {
        const nextDiff = await diffResponse.json() as Diff; setDiff(nextDiff);
        setDecisions(Object.fromEntries(nextDiff.conflicts.map((item) => [item.conflictId, "KEEP_CURRENT" as const])));
      }
    }
  }, [draftId, projectId, runId]);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);
  useEffect(() => { if (error) errorRef.current?.focus(); }, [error]);

  const formulaCounts = useMemo(() => {
    const counts = { CACHED: 0, SAFE_EVALUATED: 0, UNSUPPORTED: 0 };
    for (const row of review?.rows ?? []) for (const field of Object.values(row.fields)) {
      if (field.formula && field.formula.resultKind in counts) counts[field.formula.resultKind as keyof typeof counts]++;
    }
    return counts;
  }, [review]);

  async function resolveBlock(unclassifiedId: string, type: "CLASSIFY_AS_ROW" | "MARK_NOT_DATA") {
    if (!review) return;
    const body = type === "CLASSIFY_AS_ROW"
      ? {
        type,
        expectedReviewVersion: review.reviewVersion,
        unclassifiedId,
        row: {
          name: blockNames[unclassifiedId]?.trim(),
          description: blockDescriptions[unclassifiedId]?.trim(),
          level: 1,
          rowType: "ITEM",
          parentCandidateRowId: null,
          fields: { description: blockDescriptions[unclassifiedId]?.trim() ?? "" },
        },
      }
      : {
        type,
        expectedReviewVersion: review.reviewVersion,
        unclassifiedId,
        reason: blockReasons[unclassifiedId]?.trim(),
      };
    if (type === "CLASSIFY_AS_ROW" && !body.row?.name) { setError("Cần nhập tên cho dòng mới."); return; }
    if (type === "MARK_NOT_DATA" && (!body.reason || body.reason.length < 5)) { setError("Cần ghi lý do ít nhất 5 ký tự."); return; }
    setPending(true); setError("");
    const response = await fetch(`/api/projects/${projectId}/costflow/intake-runs/${runId}/review`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    if (!response.ok) setError("Không thể lưu cách xử lý nội dung này.");
    else await load();
    setPending(false);
  }

  async function saveField(row: CandidateRow, fieldName: string, field: CandidateField) {
    if (!review) return;
    const key = `${row.candidateRowId}:${fieldName}`;
    const reason = reasons[key]?.trim();
    if (!reason) { setError("Mỗi thay đổi cần có lý do."); return; }
    setPending(true); setError("");
    const response = await fetch(`/api/projects/${projectId}/costflow/intake-runs/${runId}/review`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ expectedReviewVersion: review.reviewVersion, edits: [{ candidateRowId: row.candidateRowId, field: fieldName,
        value: edits[key] ?? field.value, reason, locators: field.locators }], warningDecisions: [] }) });
    if (!response.ok) setError("Bản rà soát đã thay đổi hoặc giá trị chưa hợp lệ.");
    else setReview(await response.json() as Review);
    setPending(false);
  }

  async function decideWarning(warning: Warning) {
    if (!review || !warningReasons[warning.warningId]?.trim()) { setError("Cần ghi lý do khi chấp nhận cảnh báo."); return; }
    setPending(true); setError("");
    const response = await fetch(`/api/projects/${projectId}/costflow/intake-runs/${runId}/review`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ expectedReviewVersion: review.reviewVersion, edits: [], warningDecisions: [{ warningId: warning.warningId, decision: "ACCEPT", reason: warningReasons[warning.warningId] }] }) });
    if (!response.ok) setError("Không thể lưu quyết định cảnh báo."); else setReview(await response.json() as Review);
    setPending(false);
  }

  async function apply() {
    const fuzzyReady = (diff?.unresolvedRows ?? []).every((item) => rowResolutions[item.candidateRowId]);
    if (!review || !diff || !draftId || !review.canApply || (!diff.canApply && !fuzzyReady)) return;
    setPending(true); setError("");
    const response = await fetch(`/api/projects/${projectId}/costflow/intake-runs/${runId}/apply`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
      draftId, expectedWorkspaceVersion: diff.workspaceVersion, expectedDraftVersion: diff.draftVersion,
      expectedReviewVersion: review.reviewVersion, idempotencyKey: crypto.randomUUID().replaceAll("-", "_"),
      groups: conflictDecisionGroups(diff.conflicts, decisions), rowResolutions: Object.values(rowResolutions),
    }) });
    if (!response.ok) setError("Bản nháp đã thay đổi hoặc dữ liệu chưa đủ điều kiện. Không có thay đổi nào được ghi.");
    else { await onChanged(); onClose(); }
    setPending(false);
  }

  const fuzzyReady = (diff?.unresolvedRows ?? []).every((item) => rowResolutions[item.candidateRowId]);
  const serverReady = !!review?.canApply && !!diff && (diff.canApply || fuzzyReady);

  return <Dialog open onClose={onClose} title="Rà soát dữ liệu đã đọc" description="Ngoại lệ mở trước; dữ liệu bình thường được thu gọn để rà soát nhanh."
    footer={<Button onClick={() => void apply()} loading={pending} disabled={!serverReady || !draftId}>Chuyển dữ liệu vào hệ thống</Button>}>
    {error && <div ref={errorRef} tabIndex={-1}><Alert tone="danger" title="Cần xử lý">{error}</Alert></div>}
    {!review ? <p role="status">Đang tải dữ liệu rà soát…</p> : <div className="ai-intake-review">
      <div className="ai-intake-review-summary"><Badge tone={review.blockers.length ? "danger" : "success"}>{review.summary.blockerCount} lỗi</Badge>
        <Badge tone="warning">{review.summary.warningCount} cảnh báo</Badge><Badge>{review.summary.rowCount} dòng</Badge></div>
      {!!review.blockers.length && <section><h3 className="tf-ui-heading">Lỗi cần xử lý</h3>{review.blockers.map((item) => <Alert key={item.blockerId} tone="danger" title={item.message}>
        <button type="button" className="tf-link" onClick={() => setSourceDetail(item.locators.map(locatorText).join(", "))}>Xem nguồn</button></Alert>)}</section>}
      {!!review.unclassified.length && <section><h3 className="tf-ui-heading">Nội dung chưa phân loại</h3>{review.unclassified.map((item) => <Alert key={item.unclassifiedId} tone="warning" title={item.reason}>
        <div className="ai-intake-resolution"><p>{item.maskedContent}</p>
          <button type="button" className="tf-link" onClick={() => setSourceDetail(item.locators.map(locatorText).join(", "))}>Xem nguồn</button>
          <div className="ai-intake-resolution-actions"><Button variant="secondary" size="sm" onClick={() => setBlockModes({ ...blockModes, [item.unclassifiedId]: "ROW" })}>Tạo dòng</Button>
            <Button variant="secondary" size="sm" onClick={() => setBlockModes({ ...blockModes, [item.unclassifiedId]: "NOT_DATA" })}>Không phải dòng dữ liệu</Button></div>
          {blockModes[item.unclassifiedId] === "ROW" && <div className="ai-intake-resolution-form"><p className="tf-ui-help">Các trường dưới đây được ghi nhận là Người dùng nhập.</p>
            <Input label="Tên hạng mục · Người dùng nhập" value={blockNames[item.unclassifiedId] ?? ""} onChange={(event) => setBlockNames({ ...blockNames, [item.unclassifiedId]: event.target.value })} />
            <Textarea label="Mô tả · Người dùng nhập" value={blockDescriptions[item.unclassifiedId] ?? ""} onChange={(event) => setBlockDescriptions({ ...blockDescriptions, [item.unclassifiedId]: event.target.value })} />
            <Button size="sm" onClick={() => void resolveBlock(item.unclassifiedId, "CLASSIFY_AS_ROW")}>Lưu thành dòng mới</Button></div>}
          {blockModes[item.unclassifiedId] === "NOT_DATA" && <div className="ai-intake-resolution-form"><Textarea label="Lý do không phải dòng dữ liệu" value={blockReasons[item.unclassifiedId] ?? ""} onChange={(event) => setBlockReasons({ ...blockReasons, [item.unclassifiedId]: event.target.value })} />
            <Button size="sm" onClick={() => void resolveBlock(item.unclassifiedId, "MARK_NOT_DATA")}>Xác nhận không phải dữ liệu</Button></div>}
        </div></Alert>)}</section>}
      {!!review.warnings.length && <section><h3 className="tf-ui-heading">Cảnh báo</h3>{review.warnings.map((warning) => <div key={warning.warningId} className="ai-intake-warning">
        <p>{warning.message}</p><Textarea label="Lý do chấp nhận" value={warningReasons[warning.warningId] ?? ""} onChange={(event) => setWarningReasons({ ...warningReasons, [warning.warningId]: event.target.value })} />
        <Button variant="secondary" size="sm" onClick={() => void decideWarning(warning)} disabled={!!warning.decision}>Chấp nhận cảnh báo</Button></div>)}</section>}
      <section><h3 className="tf-ui-heading">Công thức</h3><p>Giá trị lưu sẵn: {formulaCounts.CACHED} · Tính an toàn: {formulaCounts.SAFE_EVALUATED} · Không hỗ trợ: {formulaCounts.UNSUPPORTED}</p>
        <p className="tf-ui-help">Tổng trong workbook chỉ là căn cứ; tổng chính thức vẫn do máy chủ tính lại.</p>
        {review.formulaWarnings.map((warning) => <div key={warning.warningId} className="ai-intake-warning">
          <p>{warning.message}</p><Textarea label="Lý do chấp nhận nhóm công thức" value={warningReasons[warning.warningId] ?? ""}
            onChange={(event) => setWarningReasons({ ...warningReasons, [warning.warningId]: event.target.value })} />
          <Button variant="secondary" size="sm" onClick={() => void decideWarning(warning)} disabled={!!warning.decision}>Chấp nhận cảnh báo công thức</Button>
        </div>)}</section>
      {sourceDetail && <Alert tone="info" title="Nguồn chính xác"><span className="tf-ai-tech">{sourceDetail}</span></Alert>}
      <Button variant="secondary" onClick={() => setShowAll((value) => !value)}>{showAll ? "Thu gọn dữ liệu đúng" : "Xem toàn bộ"}</Button>
      {showAll && review.validRowsCollapsed && <Table caption="Toàn bộ dòng dữ liệu đã đọc" className="ai-intake-responsive-table"><thead><tr><th scope="col">Dòng</th><th scope="col">Trường</th><th scope="col">Giá trị</th><th scope="col">Nguồn</th><th scope="col">Thao tác</th></tr></thead>
        <tbody>{review.rows.flatMap((row) => Object.entries(row.fields).map(([fieldName, field]) => { const key = `${row.candidateRowId}:${fieldName}`; return <tr key={key}>
          <th scope="row">{row.candidateRowId}</th><td>{fieldName}</td><td><Input aria-label={`${fieldName} của ${row.candidateRowId}`} value={edits[key] ?? field.value ?? ""}
            onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
            onKeyDown={(event) => { if (event.key === "Enter" && !composing.current) event.currentTarget.blur(); }}
            onChange={(event) => setEdits({ ...edits, [key]: event.target.value })} /></td>
          <td><button type="button" className="tf-link" onClick={() => setSourceDetail(field.locators.map(locatorText).join(", "))}>Xem nguồn</button></td>
          <td><Input aria-label={`Lý do sửa ${fieldName}`} value={reasons[key] ?? ""} onChange={(event) => setReasons({ ...reasons, [key]: event.target.value })} placeholder="Lý do" />
            <Button variant="secondary" size="sm" onClick={() => void saveField(row, fieldName, field)}>Lưu sửa</Button></td></tr>; }))}</tbody></Table>}
      {diff && <><AiIntakeConflictReview conflicts={diff.conflicts} decisions={decisions} onChange={setDecisions} />
        {!!diff.unresolvedRows.length && <section><h3 className="tf-ui-heading">Dòng gần giống cần xác định</h3>{diff.unresolvedRows.map((item) => <Alert key={item.candidateRowId} tone="warning" title={item.candidateRowId}>
          <p>Gợi ý hiện có: {item.suggestedCurrentRowId}</p><div className="ai-intake-resolution-actions">
            <Button variant={rowResolutions[item.candidateRowId]?.resolution === "SAME" ? "primary" : "secondary"} size="sm" onClick={() => setRowResolutions({ ...rowResolutions, [item.candidateRowId]: { candidateRowId: item.candidateRowId, resolution: "SAME", currentRowId: item.suggestedCurrentRowId } })}>Cùng dòng</Button>
            <Button variant={rowResolutions[item.candidateRowId]?.resolution === "NEW" ? "primary" : "secondary"} size="sm" onClick={() => setRowResolutions({ ...rowResolutions, [item.candidateRowId]: { candidateRowId: item.candidateRowId, resolution: "NEW", currentRowId: null } })}>Dòng mới</Button>
          </div></Alert>)}</section>}</>}
      {!draftId && <Alert tone="warning" title="Chưa có bản nháp đích">Tạo hoặc mở một bản nháp Báo giá & IC để chuyển dữ liệu.</Alert>}
    </div>}
  </Dialog>;
}
