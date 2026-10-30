"use client";

import { useEffect, useReducer, useRef, useState, useTransition, type ChangeEvent } from "react";
import { useRouter } from "next/navigation";
import { confirmExcelIntakeAction } from "@/app/actions/costflowExcelIntake";
import { Dialog } from "@/components/ui/Dialog";
import { Button } from "@/components/ui/Button";
import { Input as Field, Textarea } from "@/components/ui/Field";
import { Alert, Table } from "@/components/ui/Presentation";
import type { ExcelIntakePreview } from "@/lib/costflow/excelIntakeParser";
import { excelIntakeDiagnosticTargetId, type ExcelIntakeDiagnosticIdentity } from "@/lib/costflow/excelIntake";
import { createExcelPreviewState, reduceExcelPreviewState } from "@/lib/costflow/excelPreviewState";
import AiExcelMappingReview, { type MappingStage } from "@/components/ai/AiExcelMappingReview";
import type { ReviewedExcelMapping } from "@/lib/ai/excel/mapping";
import type { ExcelIntakeSourceIssue } from "@/lib/costflow/excelIntakeParser";

const editableFields = [
  "sell.quantity", "sell.days", "sell.unitPrice", "sell.vatPercent", "sell.basis", "sell.note",
  "buy.quantity", "buy.days", "buy.unitPrice", "buy.vatPercent", "buy.basis", "buy.note", "buy.supplier",
] as const;
type EditableField = typeof editableFields[number];
const editableFieldLabels: Record<EditableField, string> = {
  "sell.quantity": "SL bán", "sell.days": "Số ngày bán", "sell.unitPrice": "Đơn giá bán",
  "sell.vatPercent": "VAT bán", "sell.basis": "Cơ sở giá bán", "sell.note": "Ghi chú bán",
  "buy.quantity": "SL mua", "buy.days": "Số ngày mua", "buy.unitPrice": "Đơn giá mua",
  "buy.vatPercent": "VAT mua", "buy.basis": "Cơ sở giá mua", "buy.note": "Ghi chú mua",
  "buy.supplier": "Nhà cung cấp",
};
const excelFieldLabels: Record<string, string> = {
  name: "Hạng mục", description: "Mô tả", "sell.unit": "ĐVT bán", "buy.unit": "ĐVT mua",
  ...editableFieldLabels,
};
const excelFieldLabel = (field: string) => excelFieldLabels[field] ?? "Trường dữ liệu";
const formatFileSize = (size: number) => size < 1024 * 1024
  ? `${new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 0 }).format(size / 1024)} KB`
  : `${new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 }).format(size / (1024 * 1024))} MB`;

function editableValue(row: ExcelIntakePreview["rows"][number], field: EditableField) {
  if (field === "buy.supplier") return row.buy.supplier;
  const [side, key] = field.split(".") as ["sell" | "buy", "quantity" | "days" | "unitPrice" | "vatPercent" | "basis" | "note"];
  return row[side][key];
}

type SessionView = {
  state: "ACTIONABLE" | "READ_ONLY_CONSUMED" | "NON_ACTIONABLE_EXPIRED" | "NON_ACTIONABLE_SUPERSEDED" | "NON_ACTIONABLE_CANCELLED";
  previewSessionId: string;
  expiresAt: string;
  operationKind: "NEW_DRAFT" | "ROUND_TRIP";
  display?: ExcelIntakePreview;
  result?: { draftId?: string } | null;
  source?: { filename: string; sha256: string; downloadUrl: string } | null;
};

type IntakeState = {
  open: boolean;
  mode: "PASTE" | "XLSX";
  paste: string;
  file: File | null;
  sheet: string;
  range: string;
  corrections: Record<string, string>;
  decimalResolutions: Record<string, "VISIBLE" | "CANONICAL">;
  preview: ExcelIntakePreview | null;
  session: SessionView | null;
  resumeSessionId: string;
  sourceRevision: number;
  requestId: number;
  pending: boolean;
  error: string;
  issue: ExcelIntakeSourceIssue | null;
  mappingStage: MappingStage | null;
};
type IntakeAction =
  | { type: "OPEN" }
  | { type: "CLOSE" }
  | { type: "SET_MODE"; mode: IntakeState["mode"] }
  | { type: "SET_SOURCE"; key: "paste" | "sheet" | "range" | "resumeSessionId"; value: string }
  | { type: "SET_FILE"; file: File | null }
  | { type: "CORRECT"; key: string; value: string }
  | { type: "RESOLVE_DECIMAL"; conflictId: string; value: "VISIBLE" | "CANONICAL" }
  | { type: "REQUEST_STARTED"; requestId: number }
  | { type: "PREVIEW_OK"; requestId: number; session: SessionView | null }
  | { type: "MAPPING_READY"; requestId: number; stage: MappingStage }
  | { type: "REQUEST_FAILED"; requestId: number; message: string; issue?: ExcelIntakeSourceIssue | null };

export const initialExcelIntakeState: IntakeState = { open: false, mode: "PASTE", paste: "", file: null, sheet: "", range: "", corrections: {}, decimalResolutions: {}, preview: null, session: null, resumeSessionId: "", sourceRevision: 1, requestId: 0, pending: false, error: "", issue: null, mappingStage: null };

export function excelIntakeReducer(state: IntakeState, action: IntakeAction): IntakeState {
  if (action.type === "OPEN") return { ...state, open: true };
  if (action.type === "CLOSE") return { ...state, open: false };
  if (action.type === "SET_MODE") return { ...state, mode: action.mode, mappingStage: null, error: "", issue: null };
  if (action.type === "SET_SOURCE") return { ...state, [action.key]: action.value, mappingStage: action.key === "resumeSessionId" ? state.mappingStage : null, error: "", issue: null };
  if (action.type === "SET_FILE") return { ...state, file: action.file, mappingStage: null, error: "", issue: null };
  if (action.type === "CORRECT") return { ...state, corrections: { ...state.corrections, [action.key]: action.value } };
  if (action.type === "RESOLVE_DECIMAL") return { ...state, decimalResolutions: { ...state.decimalResolutions, [action.conflictId]: action.value } };
  if (action.type === "REQUEST_STARTED") return { ...state, requestId: action.requestId, pending: true, error: "", issue: null };
  if (action.requestId !== state.requestId) return state;
  if (action.type === "MAPPING_READY") return { ...state, pending: false, session: null, preview: null, mappingStage: action.stage, error: "", issue: null };
  if (action.type === "PREVIEW_OK") return { ...state, pending: false, session: action.session, preview: action.session?.display ?? null, mappingStage: null, resumeSessionId: action.session?.previewSessionId ?? state.resumeSessionId, corrections: {}, decimalResolutions: {}, error: "", issue: null };
  return { ...state, pending: false, error: action.message, issue: action.issue ?? null, mappingStage: null };
}

export default function ExcelIntakeDialog({ projectId, version, files = [], disabled = false }: { projectId: string; version: number; files?: { id: string; name: string; createdAt?: string }[]; disabled?: boolean }) {
  const [state, dispatch] = useReducer(excelIntakeReducer, initialExcelIntakeState);
  const [authority, authorityDispatch] = useReducer(reduceExcelPreviewState<
    { mode: IntakeState["mode"]; paste: string; file: File | null; sheet: string; range: string },
    ExcelIntakePreview
  >, createExcelPreviewState({ mode: "PASTE", paste: "", file: null, sheet: "", range: "" }));
  const [discardOpen, setDiscardOpen] = useState(false);
  const [safeCopyOpen, setSafeCopyOpen] = useState(false);
  const [safeCopyConfirmed, setSafeCopyConfirmed] = useState(false);
  const [safeCopyPending, setSafeCopyPending] = useState(false);
  const [safeCopyError, setSafeCopyError] = useState("");
  const [safeCopyReceipt, setSafeCopyReceipt] = useState<{ originalSha256: string; transformedSha256: string; count: number } | null>(null);
  const [stagedChange, setStagedChange] = useState<IntakeAction | null>(null);
  const [confirmError, setConfirmError] = useState("");
  const [confirmPending, startConfirm] = useTransition();
  const router = useRouter();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const sourceIssueRef = useRef<HTMLDivElement>(null);
  const sequence = useRef(0);
  const visiblePreview = state.mappingStage ? null : authority.currentProjection ?? authority.staleProjection;
  const blocking = visiblePreview?.errors.length ?? 0;
  const unresolvedDecimals = visiblePreview?.decimalConflicts.filter(conflict => !state.decimalResolutions[conflict.conflictId]).length ?? 0;
  const actionable = state.session?.state === "ACTIONABLE" && state.session.operationKind === "NEW_DRAFT" && authority.actionableSessionId === state.session.previewSessionId;

  useEffect(() => { if (!state.open) triggerRef.current?.focus(); }, [state.open]);
  useEffect(() => {
    const refreshStatus = async () => {
      if (!state.open || !state.session?.previewSessionId) return;
      const response = await fetch(`/api/projects/${projectId}/costflow/excel-intake/sessions/${encodeURIComponent(state.session.previewSessionId)}`, { cache: "no-store" });
      if (!response.ok) return;
      const body = await response.json() as SessionView;
      authorityDispatch({ type: "SERVER_STATUS", serverState: body.state });
    };
    window.addEventListener("focus", refreshStatus);
    return () => window.removeEventListener("focus", refreshStatus);
  }, [projectId, state.open, state.session?.previewSessionId]);

  async function requestSession(request: Promise<Response>, requestId: number, sourceRevision: number) {
    try {
      const response = await request;
      const body = await response.json() as (SessionView & { error?: string; issue?: ExcelIntakeSourceIssue }) | MappingStage;
      if (requestId !== sequence.current) return;
      if (body.state === "MANUAL_MAPPING") {
        dispatch({ type: "MAPPING_READY", requestId, stage: body });
        authorityDispatch({ type: "MAPPING_READY", sourceRevision });
        return;
      }
      if (!response.ok || body.error) {
        const message = body.error || "Không đọc được phiên xem trước.";
        dispatch({ type: "REQUEST_FAILED", requestId, message, issue: body.issue });
        authorityDispatch({ type: "RESPONSE_FAILED", sourceRevision, message });
        return;
      }
      if (body.operationKind !== "NEW_DRAFT") throw new Error("Phiên xem trước không thuộc luồng tạo nháp mới.");
      dispatch({ type: "PREVIEW_OK", requestId, session: body });
      if (body.state === "ACTIONABLE" && body.display) authorityDispatch({ type: "RESPONSE_SUCCEEDED", sourceRevision, sessionId: body.previewSessionId, projection: body.display });
      else authorityDispatch({ type: "SESSION_LOADED", serverState: body.state, sessionId: body.previewSessionId, projection: body.display ?? null });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Không đọc được phiên xem trước.";
      dispatch({ type: "REQUEST_FAILED", requestId, message });
      authorityDispatch({ type: "RESPONSE_FAILED", sourceRevision, message });
    }
  }

  async function preview(mapping?: ReviewedExcelMapping, aiSourceId?: string, fileOverride?: File, sourceRevisionOverride?: number) {
    const requestId = ++sequence.current;
    const sourceRevision = sourceRevisionOverride ?? authority.sourceRevision;
    dispatch({ type: "REQUEST_STARTED", requestId });
    authorityDispatch({ type: "REQUEST_STARTED", sourceRevision });
    const form = new FormData();
    form.set("paste", state.paste);
    form.set("sheet", state.sheet);
    form.set("range", state.range);
    form.set("sourceRevision", String(sourceRevision));
    if (state.mode === "XLSX" && (fileOverride ?? state.file)) form.set("file", fileOverride ?? state.file!);
    if (state.mode === "XLSX") form.set("aiMappingIntent", "true");
    if (mapping) form.set("reviewedMapping", JSON.stringify(mapping));
    if (aiSourceId) form.set("aiSourceId", aiSourceId);
    await requestSession(fetch(`/api/projects/${projectId}/costflow/excel-intake/preview`, { method: "POST", body: form }), requestId, sourceRevision);
  }

  async function resume() {
    const sessionId = state.resumeSessionId.trim();
    if (!sessionId) return;
    const requestId = ++sequence.current;
    dispatch({ type: "REQUEST_STARTED", requestId });
    await requestSession(fetch(`/api/projects/${projectId}/costflow/excel-intake/sessions/${encodeURIComponent(sessionId)}`, { cache: "no-store" }), requestId, authority.sourceRevision);
  }

  const nextSource = (action: IntakeAction) => ({
    mode: action.type === "SET_MODE" ? action.mode : state.mode,
    paste: action.type === "SET_SOURCE" && action.key === "paste" ? action.value : state.paste,
    file: action.type === "SET_FILE" ? action.file : state.file,
    sheet: action.type === "SET_SOURCE" && action.key === "sheet" ? action.value : state.sheet,
    range: action.type === "SET_SOURCE" && action.key === "range" ? action.value : state.range,
  });

  async function continueSourceChange(action = stagedChange) {
    if (!action) return;
    const oldSessionId = authority.pendingSourceChange?.previous.actionableSessionId ?? authority.actionableSessionId;
    try {
      if (oldSessionId) {
        const response = await fetch(`/api/projects/${projectId}/costflow/excel-intake/sessions/${encodeURIComponent(oldSessionId)}`, { method: "DELETE" });
        if (!response.ok) throw new Error("Không thể hủy phiên cũ trên máy chủ.");
      }
      dispatch(action);
      authorityDispatch({ type: "SOURCE_CANCELLED" });
      setDiscardOpen(false);
      setStagedChange(null);
    } catch (error) {
      authorityDispatch({ type: "SOURCE_CANCEL_FAILED", message: error instanceof Error ? error.message : "Không thể hủy phiên cũ trên máy chủ." });
    }
  }

  function proposeSourceChange(action: IntakeAction) {
    const source = nextSource(action);
    const hasChoices = Object.keys(state.corrections).length > 0 || Object.keys(state.decimalResolutions).length > 0;
    authorityDispatch({ type: "SOURCE_CHANGE_INTENT", source });
    setStagedChange(action);
    if (hasChoices) setDiscardOpen(true);
    else void continueSourceChange(action);
  }

  async function stayOnSource() {
    const oldSessionId = authority.pendingSourceChange?.previous.actionableSessionId;
    if (!oldSessionId) {
      authorityDispatch({ type: "STAY_CONFIRMED", serverState: "ACTIONABLE" });
    } else {
      const response = await fetch(`/api/projects/${projectId}/costflow/excel-intake/sessions/${encodeURIComponent(oldSessionId)}`, { cache: "no-store" });
      const body = await response.json() as SessionView;
      authorityDispatch({ type: "STAY_CONFIRMED", serverState: response.ok ? body.state : "NON_ACTIONABLE_CANCELLED" });
    }
    setDiscardOpen(false);
    setStagedChange(null);
  }

  const corrected = (rowKey: string, field: string, fallback: string | null) => state.corrections[`${rowKey}.${field}`] ?? fallback ?? "";
  const focusIssue = (issue: ExcelIntakeDiagnosticIdentity) => document.getElementById(excelIntakeDiagnosticTargetId(issue))?.focus();
  const confirm = () => {
    if (!visiblePreview || !state.session || !actionable || blocking || unresolvedDecimals) return;
    setConfirmError("");
    startConfirm(async () => {
      const result = await confirmExcelIntakeAction({ projectId, previewSessionId: state.session!.previewSessionId, expectedVersion: version, idempotencyKey: `excel-intake:${crypto.randomUUID()}`, corrections: state.corrections, decimalResolutions: state.decimalResolutions });
      if ("error" in result) { setConfirmError(result.error); return; }
      router.push(`/projects/${projectId}/costflow/paired?draftId=${encodeURIComponent(result.draftId)}`);
    });
  };

  const readOnly = !!state.session && !actionable;
  const intakeStep = visiblePreview ? 3 : state.pending || state.error || state.mappingStage ? 2 : 1;
  const formulaIssue = state.issue?.code === "FORMULA_INPUT" ? state.issue : null;
  const safeCopyAvailable = !!formulaIssue?.formulas.length && formulaIssue.formulas.every(item => item.safeCopyAvailable);
  const formatFormulaValue = (value: string | number | boolean | null) => value === null ? "Không có giá trị đã lưu" : typeof value === "string" ? value || "(chuỗi rỗng)" : String(value);
  useEffect(() => {
    if (formulaIssue) sourceIssueRef.current?.focus();
  }, [formulaIssue]);

  function openSafeCopyReview() {
    setSafeCopyConfirmed(false);
    setSafeCopyError("");
    setSafeCopyOpen(true);
  }

  async function createSafeCopy() {
    if (!state.file || !formulaIssue || !safeCopyAvailable || !safeCopyConfirmed) return;
    setSafeCopyPending(true);
    setSafeCopyError("");
    try {
      const form = new FormData();
      form.set("file", state.file);
      form.set("sheet", state.sheet);
      form.set("range", state.range);
      form.set("confirmed", "true");
      const response = await fetch(`/api/projects/${projectId}/costflow/excel-intake/safe-copy`, { method: "POST", body: form });
      if (!response.ok) {
        const body = await response.json() as { error?: string };
        throw new Error(body.error || "Không thể tạo bản nhập an toàn.");
      }
      const blob = await response.blob();
      const filename = state.file.name.replace(/\.xlsx$/i, "") + "-safe-import.xlsx";
      const safeFile = new File([blob], filename, { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      const receipt = {
        originalSha256: response.headers.get("X-TaskFlow-Original-SHA256") ?? "",
        transformedSha256: response.headers.get("X-TaskFlow-Transformed-SHA256") ?? "",
        count: Number(response.headers.get("X-TaskFlow-Replaced-Formula-Count") ?? formulaIssue.formulas.length),
      };
      const downloadUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = downloadUrl;
      anchor.download = filename;
      anchor.click();
      URL.revokeObjectURL(downloadUrl);

      const next = { mode: state.mode, paste: state.paste, file: safeFile, sheet: state.sheet, range: state.range };
      dispatch({ type: "SET_FILE", file: safeFile });
      authorityDispatch({ type: "SOURCE_CHANGE_INTENT", source: next });
      authorityDispatch({ type: "SOURCE_CANCELLED" });
      setSafeCopyReceipt(receipt);
      setSafeCopyOpen(false);
      setSafeCopyConfirmed(false);
      await preview(undefined, undefined, safeFile, authority.sourceRevision + 1);
    } catch (error) {
      setSafeCopyError(error instanceof Error ? error.message : "Không thể tạo bản nhập an toàn.");
    } finally {
      setSafeCopyPending(false);
    }
  }
  return <>
    <Button ref={triggerRef} variant="secondary" size="sm" disabled={disabled} onClick={() => dispatch({ type: "OPEN" })}>Nhập từ Excel</Button>
    <Dialog open={state.open} onClose={() => dispatch({ type: "CLOSE" })} title="Nhập Báo giá & IC từ Excel" description="Kiểm tra nguồn, rà soát dữ liệu rồi mới tạo nháp. Chưa có hồ sơ nào được ghi." className="excel-intake-dialog"
      footer={<>
        {formulaIssue ? <><Button variant="secondary" onClick={() => fileInputRef.current?.click()}>Chọn tệp đã sửa</Button>{safeCopyAvailable && <Button onClick={openSafeCopyReview}>Tạo bản nhập an toàn</Button>}</> : state.mappingStage ? null : visiblePreview ? <>
          <Button variant="secondary" onClick={() => void preview()} loading={state.pending}>Kiểm tra lại nguồn</Button>
          <Button onClick={confirm} loading={confirmPending} disabled={state.pending || confirmPending || blocking > 0 || unresolvedDecimals > 0 || !state.preview || !actionable}>Tạo nháp Báo giá &amp; IC</Button>
        </> : <Button onClick={() => void preview()} loading={state.pending} loadingLabel="Đang kiểm tra file…" disabled={state.mode === "XLSX" ? !state.file : !state.paste.trim()}>{state.mode === "XLSX" ? "Kiểm tra file" : "Xem trước dữ liệu"}</Button>}
      </>}>
      <ol className="excel-intake-steps" aria-label="Tiến độ nhập Excel">
        <li aria-current={intakeStep === 1 ? "step" : undefined} data-complete={intakeStep > 1}><span>1</span><div><strong>Chọn nguồn</strong><small>Tệp XLSX hoặc bảng dán</small></div></li>
        <li aria-current={intakeStep === 2 ? "step" : undefined} data-complete={intakeStep > 2}><span>2</span><div><strong>Kiểm tra</strong><small>Cấu trúc và dữ liệu nguồn</small></div></li>
        <li aria-current={intakeStep === 3 ? "step" : undefined}><span>3</span><div><strong>Rà soát</strong><small>Xác nhận trước khi tạo nháp</small></div></li>
      </ol>
      <section aria-labelledby="excel-intake-source-heading" className="excel-intake-source-card">
      <div className="flex flex-wrap items-center justify-between gap-3"><div><h3 id="excel-intake-source-heading" className="font-semibold">Nguồn dữ liệu</h3><p className="tf-ui-help">Ưu tiên file XLSX theo mẫu; bảng dán phù hợp cho dữ liệu ngắn.</p></div><div className="excel-intake-mode-switch">
        <Button variant={state.mode === "PASTE" ? "primary" : "secondary"} onClick={() => proposeSourceChange({ type: "SET_MODE", mode: "PASTE" })}>Dán bảng</Button>
        <Button variant={state.mode === "XLSX" ? "primary" : "secondary"} onClick={() => proposeSourceChange({ type: "SET_MODE", mode: "XLSX" })}>Tải XLSX</Button>
      </div></div>
      {state.mode === "PASTE" ? <Textarea label="Dữ liệu nhiều ô" value={state.paste} onChange={event => proposeSourceChange({ type: "SET_SOURCE", key: "paste", value: event.target.value })} /> :
        <div className="space-y-2"><label htmlFor="excel-intake-file" className="block font-semibold">Tệp XLSX</label>
          <input ref={fileInputRef} id="excel-intake-file" className="sr-only" type="file"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            onChange={(event: ChangeEvent<HTMLInputElement>) => proposeSourceChange({ type: "SET_FILE", file: event.target.files?.[0] ?? null })} />
          {state.file ? <div className="excel-intake-file-card"><div><strong className="break-words">{state.file.name}</strong><p className="tf-ui-help">{formatFileSize(state.file.size)} · File chỉ được đọc để tạo bản xem trước.</p></div><Button variant="secondary" onClick={() => fileInputRef.current?.click()}>Đổi tệp</Button></div> :
            <button type="button" className="excel-intake-dropzone" onClick={() => fileInputRef.current?.click()}><strong>Chọn tệp XLSX</strong><span>File tối đa 4 MB · không ghi hồ sơ trước khi bạn xác nhận</span></button>}
        </div>}
      </section>
      <details className="excel-intake-advanced"><summary>Tùy chọn nâng cao</summary><div className="grid gap-4 pt-4 sm:grid-cols-2">
        <Field label="Sheet" hint="Để trống để hệ thống tự nhận diện." value={state.sheet} onChange={event => proposeSourceChange({ type: "SET_SOURCE", key: "sheet", value: event.target.value })} placeholder="Tự nhận diện" />
        <Field label="Vùng dữ liệu" hint="Chỉ dùng khi cần giới hạn một vùng cụ thể." value={state.range} onChange={event => proposeSourceChange({ type: "SET_SOURCE", key: "range", value: event.target.value })} placeholder="Ví dụ A6:Y40" />
        <div className="sm:col-span-2 grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end"><Field label="Mở lại phiên xem trước" hint="Dán mã phiên đã lưu để tiếp tục rà soát." value={state.resumeSessionId} onChange={event => dispatch({ type: "SET_SOURCE", key: "resumeSessionId", value: event.target.value })} placeholder="Dán mã phiên" />
          <Button variant="secondary" onClick={resume} disabled={!state.resumeSessionId.trim()} loading={state.pending}>Mở phiên đã lưu</Button></div>
      </div></details>
      <p className="tf-ui-help" aria-live="polite">{authority.notice || (state.pending ? state.mappingStage ? "Đang xử lý cấu trúc Excel…" : "Đang kiểm tra dữ liệu…" : state.error || (visiblePreview ? visiblePreview.adapter === "AI_REVIEWED" ? `Đã rà soát ánh xạ · ${visiblePreview.rows.length} dòng.` : `Đã nhận diện bằng bộ đọc chuẩn — không gọi AI · ${visiblePreview.rows.length} dòng.` : "Chọn nguồn rồi xem trước dữ liệu."))}</p>
      {state.session && <p className="tf-ui-help"><span className="tf-ai-tech">Phiên {state.session.previewSessionId}</span> · hết hạn <span className="tf-ai-tech">{new Date(state.session.expiresAt).toLocaleString("vi-VN")}</span></p>}
      {formulaIssue ? <div ref={sourceIssueRef} tabIndex={-1}><Alert tone="warning" title={`File đúng mẫu nhưng có ${formulaIssue.formulas.length} ô công thức cần xác nhận`}><p>Để giữ số liệu có nguồn rõ ràng, hệ thống không tự lấy kết quả lưu tạm của công thức.</p><ul className="mt-3 space-y-2">{formulaIssue.formulas.map(item => <li key={`${item.sheet}-${item.cell}`}><strong>{item.sheet} · <span className="tf-ai-tech">{item.cell}</span></strong><span className="block tf-ui-help">Giá trị Excel đã lưu: <span className="tf-ai-tech">{formatFormulaValue(item.cachedValue)}</span>{!item.safeCopyAvailable && " · Không thể chuyển tự động"}</span></li>)}</ul><p className="tf-ui-help mt-3">{safeCopyAvailable ? "Bạn có thể xem và xác nhận từng giá trị để hệ thống tạo một file mới; file gốc không bị thay đổi." : "Có ô không có giá trị đã lưu hợp lệ. Hãy mở file, dán dưới dạng Giá trị, lưu bản mới rồi chọn lại."}</p></Alert></div> : state.error && <Alert tone="danger" title="Chưa thể xem trước">{state.error} Dữ liệu và các ô đã sửa vẫn được giữ.</Alert>}
      {safeCopyReceipt && !formulaIssue && <Alert tone="success" title="Đã tạo bản nhập an toàn"><p>{safeCopyReceipt.count} ô công thức đã được chuyển thành giá trị trong bản sao và file này đang được kiểm tra lại.</p><details className="mt-2"><summary>Thông tin đối chiếu</summary><p className="tf-ui-help mt-2">SHA-256 nguồn: <span className="tf-ai-tech break-all">{safeCopyReceipt.originalSha256}</span></p><p className="tf-ui-help">SHA-256 bản mới: <span className="tf-ai-tech break-all">{safeCopyReceipt.transformedSha256}</span></p></details></Alert>}
      {state.mappingStage && <>
        <p className="tf-ui-help">Để dùng AI hoặc ánh xạ đã lưu, <a className="tf-link" href={`/projects/${projectId}?tab=files`}>lưu XLSX vào Tài liệu dự án</a> rồi chọn đúng tệp bên dưới. Thiết lập thủ công dùng tệp đang tải trong hộp thoại.</p>
        <AiExcelMappingReview key={state.mappingStage.fingerprint} stage={state.mappingStage} files={files} pending={state.pending}
          onAnalyze={sourceId => void preview(undefined, sourceId)} onApply={(mapping, sourceId) => void preview(mapping, sourceId)} />
      </>}
      {confirmError && <Alert tone="danger" title="Chưa thể tạo nháp">{confirmError} Dữ liệu và các ô đã sửa vẫn được giữ.</Alert>}
      {state.session?.state === "READ_ONLY_CONSUMED" && <Alert tone="success" title="Phiên đã được xác nhận">Bản xem lại chỉ đọc{state.session.result?.draftId ? ` · nháp ${state.session.result.draftId}` : ""}. {state.session.source && <a href={state.session.source.downloadUrl}>Tải nguồn {state.session.source.filename}</a>}</Alert>}
      {state.session?.state.startsWith("NON_ACTIONABLE_") && <Alert tone="warning" title="Phiên không còn hiệu lực">Phiên đã hết hạn, bị thay thế hoặc bị hủy. Dữ liệu xem trước đã được xóa.</Alert>}
      {authority.staleProjection && !authority.currentProjection && !state.mappingStage && <Alert tone="warning" title="Không còn áp dụng">Bản xem trước cũ chỉ còn để đối chiếu và không thể tạo nháp.</Alert>}
      {!!visiblePreview?.errors.length && <Alert tone="danger" title="Lỗi cần sửa"><ul>{visiblePreview.errors.map(issue => <li key={`${issue.candidateKey}-${issue.field}-${issue.source.cell}`}><button type="button" className="tf-link" onClick={() => focusIssue(issue)}>{issue.message}</button> — {issue.source.sheet} · dòng {issue.source.row} · ô {issue.source.cell}</li>)}</ul></Alert>}
      {!!visiblePreview?.warnings.length && <Alert tone="warning" title="Cảnh báo"><ul>{visiblePreview.warnings.map(issue => <li key={`${issue.candidateKey}-${issue.field}-${issue.source.cell}`}><button type="button" className="tf-link" onClick={() => focusIssue(issue)}>{issue.message}</button> — {issue.source.sheet} · dòng {issue.source.row} · ô {issue.source.cell}</li>)}</ul></Alert>}
      {!!visiblePreview?.decimalConflicts.length && <Alert tone="warning" title="Chọn giá trị cho từng ô xung đột"><div>{visiblePreview.decimalConflicts.map(conflict => <fieldset id={excelIntakeDiagnosticTargetId({ ...conflict, conflictId: conflict.conflictId })} tabIndex={-1} key={conflict.conflictId} disabled={readOnly}><legend><button type="button" className="tf-link" onClick={() => focusIssue({ ...conflict, conflictId: conflict.conflictId })}>{excelFieldLabel(conflict.field)} · ô <span className="tf-ai-tech">{conflict.source.cell}</span></button></legend><p>Hiển thị: {conflict.visible} · chính xác: {conflict.canonical}</p><label><input type="radio" name={conflict.conflictId} checked={state.decimalResolutions[conflict.conflictId] === "VISIBLE"} onChange={() => { dispatch({ type: "RESOLVE_DECIMAL", conflictId: conflict.conflictId, value: "VISIBLE" }); authorityDispatch({ type: "SET_DECIMAL_RESOLUTION", key: conflict.conflictId, value: "VISIBLE" }); }} /> Dùng giá trị hiển thị</label><label><input type="radio" name={conflict.conflictId} checked={state.decimalResolutions[conflict.conflictId] === "CANONICAL"} onChange={() => { dispatch({ type: "RESOLVE_DECIMAL", conflictId: conflict.conflictId, value: "CANONICAL" }); authorityDispatch({ type: "SET_DECIMAL_RESOLUTION", key: conflict.conflictId, value: "CANONICAL" }); }} /> Giữ giá trị chính xác</label></fieldset>)}</div></Alert>}
      {visiblePreview && <div className={`excel-intake-table-scroll ${authority.staleProjection && !authority.currentProjection ? "opacity-60" : ""}`}><p className="tf-ui-help">Sheet · dòng · ô được giữ cho từng trường nguồn.</p><Table caption="Xem trước Báo giá xanh và IC vàng" hideCaption>
        <thead><tr><th>Hạng mục</th>{editableFields.map(field => <th key={field}>{editableFieldLabels[field]}</th>)}</tr></thead>
        <tbody>{visiblePreview.rows.map(row => <tr key={row.candidateKey} className="excel-intake-row-card"><td>{row.name || row.description}{[...visiblePreview.errors, ...visiblePreview.warnings].filter(issue => issue.candidateKey === row.candidateKey && !editableFields.includes(issue.field as EditableField)).map(issue => <span id={excelIntakeDiagnosticTargetId(issue)} tabIndex={-1} className="tf-ui-help" key={`${issue.field}-${issue.source.cell}`}>{excelFieldLabel(issue.field)} · ô <span className="tf-ai-tech">{issue.source.cell}</span></span>)}</td>{editableFields.map(field => <td key={field}><input id={excelIntakeDiagnosticTargetId({ candidateKey: row.candidateKey, field, source: row.coordinates.name })} aria-label={`${editableFieldLabels[field]} · ${row.name || row.description}`} className="tf-field" disabled={readOnly || !actionable} value={corrected(row.candidateKey, field, editableValue(row, field))} onChange={event => { dispatch({ type: "CORRECT", key: `${row.candidateKey}.${field}`, value: event.target.value }); authorityDispatch({ type: "SET_CORRECTION", key: `${row.candidateKey}.${field}`, value: event.target.value }); }} /></td>)}</tr>)}</tbody>
      </Table></div>}
    </Dialog>
    <Dialog open={discardOpen} onClose={() => void stayOnSource()} title="Bỏ các lựa chọn đang sửa?" description="Đổi nguồn sẽ hủy phiên hiện tại và xóa các ô sửa, lựa chọn số thập phân.">
      <div className="tf-ui-actions"><Button variant="secondary" onClick={() => void stayOnSource()}>Ở lại</Button><Button onClick={() => void continueSourceChange()}>Tiếp tục và bỏ lựa chọn</Button></div>
    </Dialog>
    <Dialog open={safeCopyOpen} onClose={() => { if (!safeCopyPending) setSafeCopyOpen(false); }} title="Tạo bản nhập an toàn" description="Xác nhận giá trị sẽ thay công thức trong một bản XLSX mới. File gốc không bị sửa.">
      {formulaIssue && <div className="space-y-4"><div className="max-h-72 space-y-3 overflow-y-auto">{formulaIssue.formulas.map(item => <article key={`${item.sheet}-${item.cell}`} className="rounded-lg border border-[var(--border)] p-3"><p className="font-semibold">{item.sheet} · <span className="tf-ai-tech">{item.cell}</span></p><p className="tf-ui-help mt-2">Công thức</p><code className="tf-ai-tech block break-all">={item.formula}</code><p className="tf-ui-help mt-2">Giá trị sẽ ghi vào bản mới</p><strong className="tf-ai-tech block break-all">{formatFormulaValue(item.cachedValue)}</strong></article>)}</div><label className="flex items-start gap-3"><input type="checkbox" className="mt-1" checked={safeCopyConfirmed} onChange={event => setSafeCopyConfirmed(event.target.checked)} /><span>Tôi đã đối chiếu các giá trị trên và đồng ý tạo bản sao chỉ thay những ô này bằng giá trị tĩnh.</span></label>{safeCopyError && <Alert tone="danger" title="Chưa thể tạo bản an toàn">{safeCopyError}</Alert>}<div className="tf-ui-actions"><Button variant="secondary" onClick={() => setSafeCopyOpen(false)} disabled={safeCopyPending}>Hủy</Button><Button onClick={() => void createSafeCopy()} loading={safeCopyPending} loadingLabel="Đang tạo bản mới…" disabled={!safeCopyConfirmed || !safeCopyAvailable}>Tạo và kiểm tra bản mới</Button></div></div>}
    </Dialog>
  </>;
}
