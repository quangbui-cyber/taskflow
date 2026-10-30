"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Alert } from "@/components/ui/Presentation";
import type { ExcelMappingProposal, MappableField, ReviewedExcelMapping } from "@/lib/ai/excel/mapping";

export type MappingSheetView = { token: string; name: string; range: string; firstRow: number; lastRow: number;
  firstColumn: number; lastColumn: number; hiddenRows: number[]; hiddenColumns: number[]; observations: string[];
  cells: { row: number; column: number; address: string; value: string | null; formula: boolean }[] };
export type MappingStage = { state: "MANUAL_MAPPING"; fingerprint: string; manualSheets: MappingSheetView[];
  inventory: { policyVersion: string; tokenCounts: Record<string, number> }; knownError: string;
  suggestion: { status: "PROPOSED" | "MANUAL_MAPPING"; proposal: ExcelMappingProposal | null; tier: string; runId?: string | null };
  priorMappings: { id: string; label: string; adapterVersion: string; proposal: ExcelMappingProposal; createdAt: string; requiresReview: true }[] };

const fields: { key: MappableField; label: string; critical?: boolean }[] = [
  { key: "name", label: "Hạng mục" }, { key: "description", label: "Mô tả" },
  { key: "sell.unit", label: "ĐVT bán" }, { key: "sell.quantity", label: "Số lượng bán", critical: true },
  { key: "sell.days", label: "Số ngày bán", critical: true }, { key: "sell.unitPrice", label: "Đơn giá bán", critical: true },
  { key: "sell.vatPercent", label: "VAT bán", critical: true }, { key: "sell.basis", label: "Cơ sở giá bán" },
  { key: "sell.note", label: "Ghi chú bán" }, { key: "buy.unit", label: "ĐVT mua" },
  { key: "buy.quantity", label: "Số lượng mua", critical: true }, { key: "buy.days", label: "Số ngày mua", critical: true },
  { key: "buy.unitPrice", label: "Đơn giá mua", critical: true }, { key: "buy.vatPercent", label: "VAT mua", critical: true },
  { key: "buy.basis", label: "Cơ sở giá mua" }, { key: "buy.supplier", label: "Nhà cung cấp" },
  { key: "buy.note", label: "Ghi chú mua" },
];
type RowDraft = { row: number; selected: boolean; rowType: "GROUP" | "ITEM"; level: 1 | 2 | 3; parentRow: number | null };
type TableDraft = { sheet: string; range: string; headerRow: number; kind: ExcelMappingProposal["kind"];
  columns: Partial<Record<MappableField, number>>; rows: RowDraft[]; confidence: number };
type ReviewError = { message: string; targetId?: string; targetLabel?: string };
type SourceFile = { id: string; name: string; createdAt?: string };
const address = (row: number, column: number) => { let n = column; let letters = ""; while (n) { n--; letters = String.fromCharCode(65 + n % 26) + letters; n = Math.floor(n / 26); } return `${letters}${row}`; };
const safeId = (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, "-");
const rowReason = (sheet: MappingSheetView, row: number) => {
  if (sheet.hiddenRows.includes(row)) return "Dòng ẩn";
  const values = sheet.cells.filter(cell => cell.row === row).map(cell => (cell.value ?? "").toLowerCase());
  if (values.some(value => /^(tổng|total|subtotal)/.test(value))) return "Dòng tổng";
  if (values.some(value => /^(name|hạng mục|description|mô tả)$/.test(value))) return "Tiêu đề lặp";
  if (values.some(value => /^(note|ghi chú|chú thích)/.test(value))) return "Ghi chú";
  return "Chưa chọn nhập";
};
function makeTable(sheet: MappingSheetView, proposal?: ExcelMappingProposal): TableDraft {
  const selected = new Map(proposal?.rows.map(row => [row.row, row]));
  const headerRow = proposal?.headerRow ?? sheet.firstRow;
  const rows: RowDraft[] = [];
  for (let row = headerRow + 1; row <= sheet.lastRow; row++) {
    if (!sheet.cells.some(cell => cell.row === row)) continue;
    const prior = selected.get(row);
    rows.push({ row, selected: prior ? true : !proposal && rowReason(sheet, row) === "Chưa chọn nhập",
      rowType: prior?.rowType ?? "ITEM", level: prior?.level ?? 1, parentRow: prior?.parentRow ?? null });
  }
  return { sheet: sheet.name, range: proposal?.range ?? sheet.range, headerRow,
    kind: proposal?.kind ?? "PAIRED", columns: { ...proposal?.columns }, rows, confidence: proposal?.confidence ?? 0.6 };
}
function tierText(value: number, manual: boolean) {
  if (manual) return "Ánh xạ thủ công · cần xác nhận";
  const percentage = new Intl.NumberFormat("vi-VN", { style: "percent", maximumFractionDigits: 1 }).format(value);
  return value >= 0.9 ? `AI đề xuất · tin cậy ${percentage} · vẫn cần rà soát` :
    value >= 0.6 ? `AI đề xuất · tin cậy ${percentage} · bắt buộc xác nhận` : `Tin cậy ${percentage} · nên thiết lập thủ công`;
}

function proposalReason(table: TableDraft) {
  const mapped = Object.values(table.columns).filter(value => value !== undefined).length;
  const selected = table.rows.filter(row => row.selected).length;
  return `Căn cứ: nhận diện sheet “${table.sheet}”, vùng ${table.range}, ${mapped}/${fields.length} trường và ${selected} dòng được chọn.`;
}

function observationText(note: string) {
  if (/formula|công thức|cached/i.test(note)) return `${note} · Công thức hoặc giá trị lưu tạm chỉ dùng để đối chiếu, không được nhập.`;
  if (/hidden|ẩn/i.test(note)) return `${note} · Vùng ẩn được loại để tránh nhập dữ liệu ngoài phạm vi nhìn thấy.`;
  if (/header|tiêu đề/i.test(note)) return `${note} · Tiêu đề lặp không phải dòng hạng mục.`;
  if (/note|ghi chú|chú thích/i.test(note)) return `${note} · Dòng ghi chú không được nhập thành hạng mục.`;
  return `${note} · Vùng này nằm ngoài cấu trúc bảng đã chọn.`;
}

export default function AiExcelMappingReview({ stage, files, pending, onAnalyze, onApply }:
  { stage: MappingStage; files: SourceFile[]; pending: boolean;
    onAnalyze: (sourceId: string) => void; onApply: (mapping: ReviewedExcelMapping, sourceId: string) => void }) {
  const [sourceId, setSourceId] = useState("");
  const [tables, setTables] = useState<TableDraft[]>(() => stage.manualSheets.slice(0, 1).map(sheet => makeTable(sheet)));
  const [confirmed, setConfirmed] = useState<string[]>([]);
  const [runId, setRunId] = useState<string | undefined>();
  const [adapterId, setAdapterId] = useState<string | undefined>();
  const [manual, setManual] = useState(true);
  const [error, setError] = useState<ReviewError | null>(null);
  const [pendingAction, setPendingAction] = useState<"ANALYZE" | "APPLY" | null>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const selectedSource = useMemo(() => files.find(file => file.id === sourceId), [files, sourceId]);
  useEffect(() => { if (error) errorRef.current?.focus(); }, [error]);
  const choose = (proposal: ExcelMappingProposal, origin: "AI" | "PRIOR", id?: string) => {
    const proposals = [proposal, proposal.additional].filter((item): item is ExcelMappingProposal => Boolean(item));
    setTables(proposals.map(item => makeTable(stage.manualSheets.find(sheet => sheet.name === item.sheet)!, item)));
    setRunId(origin === "AI" ? stage.suggestion.runId ?? undefined : undefined);
    setAdapterId(origin === "PRIOR" ? id : undefined);
    setConfirmed([]); setManual(false); setError(null);
  };
  const update = (index: number, change: Partial<TableDraft>) => setTables(current => current.map((table, at) => at === index ? { ...table, ...change } : table));
  const confirmCell = (key: string, checked: boolean) => setConfirmed(current => checked ? [...new Set([...current, key])] : current.filter(item => item !== key));
  const apply = () => {
    if (!tables.length || !tables[0].columns.name) { setError({ message: "Chọn sheet và cột Hạng mục trước khi xem trước.", targetId: "mapping-0-name", targetLabel: "Đi tới cột Hạng mục" }); return; }
    const proposals = tables.map(table => ({ sheet: table.sheet, range: table.range, headerRow: table.headerRow,
      kind: table.kind, columns: table.columns, rows: table.rows.filter(row => row.selected).map(({ row, rowType, level, parentRow }) => ({ row, rowType, level, parentRow })), confidence: table.confidence }));
    const incompleteTable = proposals.findIndex(proposal => !proposal.rows.length || !proposal.columns.name);
    if (incompleteTable >= 0) { setError({ message: "Mỗi bảng cần cột Hạng mục và ít nhất một dòng được chọn.", targetId: `mapping-rows-${incompleteTable}`, targetLabel: "Đi tới phần chọn dòng" }); return; }
    if (tables.some(table => {
      const sheet = stage.manualSheets.find(item => item.name === table.sheet)!;
      return table.rows.filter(row => row.selected).some(row => Object.values(table.columns).some(column =>
        sheet.cells.some(cell => cell.row === row.row && cell.column === column && cell.formula)));
    })) { setError({ message: "Ô công thức chỉ để tham khảo. Chọn cột hoặc dòng chứa giá trị gốc.", targetId: "mapping-fields-0", targetLabel: "Đi tới phần ánh xạ trường" }); return; }
    const required = tables.flatMap(table => {
      const sheet = stage.manualSheets.find(item => item.name === table.sheet)!;
      return table.rows.filter(row => row.selected).flatMap(row => fields.filter(field => field.critical && table.columns[field.key] !== undefined)
        .map(field => ({ field, cell: sheet.cells.find(cell => cell.row === row.row && cell.column === table.columns[field.key]) }))
        .filter(({ cell }) => cell?.value !== null && cell?.value !== undefined && cell.value !== "")
        .map(({ cell }) => `${sheet.name}!${cell!.address}`));
    });
    const missingConfirmation = required.find(key => !confirmed.includes(key));
    if (missingConfirmation) { setError({ message: "Xác nhận từng ô số lượng, ngày, tiền và VAT từ nguồn gốc.", targetId: `confirm-${safeId(missingConfirmation)}`, targetLabel: "Đi tới ô chưa xác nhận" }); return; }
    if (!manual && !runId && !adapterId) { setError({ message: "Chọn lại đề xuất AI hoặc ánh xạ đã dùng.", targetId: "excel-ai-proposals", targetLabel: "Đi tới đề xuất" }); return; }
    setError(null);
    setPendingAction("APPLY");
    onApply({ ...proposals[0], additional: proposals[1], reviewed: true, confirmedCriticalCells: confirmed,
      runId, adapterId }, sourceId);
  };
  return <section aria-label="Rà soát cấu trúc Excel" className="space-y-4">
    <p className="tf-ui-help">Một tệp Excel · tối đa 2 sheet dữ liệu · tối đa 1 bảng mỗi loại. AI chỉ đề xuất tọa độ; hệ thống đọc lại giá trị từ đúng ô nguồn.</p>
    <Alert tone="warning" title="Cần rà soát cấu trúc">{stage.knownError} {stage.suggestion.status !== "PROPOSED" && "AI chưa thể nhận diện cấu trúc. Bạn có thể tiếp tục chọn sheet, vùng dữ liệu, hàng tiêu đề, cột và cấp hạng mục thủ công."}</Alert>
    <Alert title="Giới hạn quyền của AI">AI không có quyền duyệt hồ sơ, xác nhận thuế, cho phép chi tiền, ký chứng từ hoặc đóng tài chính. Mọi đề xuất phải được bạn rà soát trước khi tạo bản xem trước.</Alert>
    <Alert title="Dữ liệu gửi cho AI">Chỉ cấu trúc đã rút gọn và che dữ liệu nhạy cảm được gửi để nhận diện tọa độ. Tệp gốc, giá trị ngoài phạm vi và nội dung không cần thiết không được gửi. Server đối chiếu nội dung và SHA-256 trước khi phân tích.</Alert>
    <label className="block text-sm">Bản XLSX gốc trong Tài liệu dự án
      <select className="tf-field block w-full" value={sourceId} onChange={event => setSourceId(event.target.value)}>
        <option value="">Chọn tệp khớp với XLSX đang xem</option>
        {files.filter(file => /\.xlsx$/i.test(file.name)).map(file => <option key={file.id} value={file.id}>{file.name}</option>)}
      </select>
    </label>
    {selectedSource && <div className="ai-excel-source-identity" aria-live="polite"><strong>{selectedSource.name}</strong>
      <span className="tf-ai-tech">Mã tệp {selectedSource.id}</span>
      {selectedSource.createdAt && <span className="tf-ai-tech">Tải lên {new Date(selectedSource.createdAt).toLocaleString("vi-VN")}</span>}
    </div>}
    {!sourceId && <p className="tf-ui-help">Chọn tệp nguồn đã lưu để bật “AI nhận diện cấu trúc”, hoặc tiếp tục bằng “Thiết lập thủ công”.</p>}
    <div className="tf-ui-actions"><Button loading={pending && pendingAction === "ANALYZE"} loadingLabel="Đang nhận diện cấu trúc…" disabled={!sourceId || pending} onClick={() => { setPendingAction("ANALYZE"); onAnalyze(sourceId); }}>AI nhận diện cấu trúc</Button>
      <Button variant="secondary" disabled={pending} onClick={() => { setTables(stage.manualSheets.slice(0, 1).map(sheet => makeTable(sheet))); setManual(true); setRunId(undefined); setAdapterId(undefined); setConfirmed([]); setError(null); }}>Thiết lập thủ công</Button></div>
    <p className="tf-ui-help" aria-live="polite">{pending && pendingAction === "ANALYZE" ? "Đang nhận diện cấu trúc Excel từ nguồn đã chọn…" : "Chỉ chạy AI khi bạn bấm nút. Thiết lập thủ công luôn sẵn sàng."}</p>
    <div id="excel-ai-proposals" tabIndex={-1} className="space-y-3">
    {stage.suggestion.proposal && <div className="ai-excel-proposal"><p className="tf-ai-tech">{tierText(stage.suggestion.proposal.confidence, false)}</p><p className="tf-ui-help">{proposalReason(makeTable(stage.manualSheets.find(sheet => sheet.name === stage.suggestion.proposal!.sheet)!, stage.suggestion.proposal))}</p><Button variant="secondary" onClick={() => choose(stage.suggestion.proposal!, "AI")}>Dùng đề xuất AI</Button></div>}
    {stage.priorMappings.map(item => <div key={item.id} className="ai-excel-proposal space-y-2"><p>Đã từng dùng mapping này · adapter <span className="tf-ai-tech">{item.adapterVersion}</span> · xác nhận lần cuối <span className="tf-ai-tech">{new Date(item.createdAt).toLocaleString("vi-VN")}</span></p>
      <details><summary>Xem mapping</summary><p className="tf-ui-help mt-2">Sheet “{item.proposal.sheet}” · vùng <span className="tf-ai-tech">{item.proposal.range}</span> · {Object.values(item.proposal.columns).filter(value => value !== undefined).length}/{fields.length} trường · {item.proposal.rows.length} dòng.</p></details>
      <Button variant="secondary" onClick={() => choose(item.proposal, "PRIOR", item.id)}>Dùng làm đề xuất</Button></div>)}
    </div>
    {tables.map((table, index) => {
      const sheet = stage.manualSheets.find(item => item.name === table.sheet)!;
      const selectedRows = table.rows.filter(row => row.selected);
      const mappedFields = Object.values(table.columns).filter(value => value !== undefined).length;
      const requiredCells = selectedRows.flatMap(row => fields.filter(field => field.critical && table.columns[field.key] !== undefined)
        .map(field => sheet.cells.find(cell => cell.row === row.row && cell.column === table.columns[field.key]))
        .filter(cell => cell?.value !== null && cell?.value !== undefined && cell.value !== "" && !cell.formula)
        .map(cell => `${sheet.name}!${cell!.address}`));
      const confirmedCells = requiredCells.filter(key => confirmed.includes(key)).length;
      return <fieldset key={index} className="ai-excel-mapping-fieldset space-y-4"><legend className="tf-ui-heading">Bảng {index + 1}</legend>
        <ol className="ai-excel-review-progress" aria-label={`Tiến độ rà soát bảng ${index + 1}`}>
          <li><strong>1. Nguồn</strong><span className="tf-ai-tech">{table.sheet}!{table.range}</span></li>
          <li><strong>2. Trường dữ liệu</strong><span>{mappedFields}/{fields.length} đã ánh xạ</span></li>
          <li><strong>3. Ô trọng yếu</strong><span>{confirmedCells}/{requiredCells.length} đã xác nhận</span></li>
        </ol>
        <div className="ai-excel-confidence"><p className="tf-ai-tech">{tierText(table.confidence, manual)}</p><p className="tf-ui-help">{proposalReason(table)}</p></div>
        <details className="ai-excel-review-section" open><summary>Thiết lập bảng</summary><div className="grid gap-3 pt-3 sm:grid-cols-2">
          <label>Sheet<select className="tf-field block w-full" value={table.sheet} onChange={event => { const next = stage.manualSheets.find(item => item.name === event.target.value)!; update(index, makeTable(next)); }}>
            {stage.manualSheets.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}</select></label>
          <label>Loại bảng<select className="tf-field block w-full" value={table.kind} onChange={event => update(index, { kind: event.target.value as TableDraft["kind"] })}><option value="PAIRED">Báo giá + IC</option><option value="QUOTATION">Báo giá</option><option value="IC">IC</option></select></label>
          <label>Vùng dữ liệu<input className="tf-field tf-ai-tech block w-full" value={table.range} onChange={event => update(index, { range: event.target.value })} /></label>
          <label>Hàng tiêu đề<input className="tf-field tf-ai-tech block w-full" type="number" min={sheet.firstRow} max={sheet.lastRow} value={table.headerRow} onChange={event => update(index, { headerRow: Number(event.target.value) })} /></label>
        </div></details>
        <details id={`mapping-fields-${index}`} tabIndex={-1} className="ai-excel-review-section" open><summary>Ánh xạ trường dữ liệu · {mappedFields}/{fields.length}</summary>
        <div className="overflow-x-auto pt-3"><table className="ai-excel-mapping-table w-full text-sm"><caption className="text-left">Ô nguồn và trường CostFlow</caption><thead><tr><th scope="col">Trường CostFlow</th><th scope="col">Cột nguồn</th><th scope="col">Loại và hierarchy</th><th scope="col">Tin cậy / căn cứ</th><th scope="col">Ô nguồn và xác nhận</th></tr></thead><tbody>{fields.map(field => {
          const column = table.columns[field.key];
          const sourceCells = column === undefined ? [] : table.rows.filter(row => row.selected).map(row =>
            sheet.cells.find(cell => cell.row === row.row && cell.column === column)).filter((cell): cell is MappingSheetView["cells"][number] => Boolean(cell));
          return <tr key={field.key}><th scope="row">{field.label}{field.critical && " · Bắt buộc xác nhận"}</th><td data-label="Cột nguồn"><label className="sr-only" htmlFor={`mapping-${index}-${field.key}`}>Cột nguồn cho {field.label}</label>
            <select id={`mapping-${index}-${field.key}`} className="tf-field tf-ai-tech" value={column ?? ""} onChange={event => update(index, { columns: { ...table.columns, [field.key]: event.target.value ? Number(event.target.value) : undefined } })}>
              <option value="">Chưa ánh xạ</option>{Array.from({ length: sheet.lastColumn - sheet.firstColumn + 1 }, (_, offset) => sheet.firstColumn + offset).filter(value => !sheet.hiddenColumns.includes(value)).map(value => <option key={value} value={value}>{address(table.headerRow, value)}</option>)}
            </select></td><td data-label="Loại và hierarchy"><strong>{table.kind === "QUOTATION" ? "Báo giá" : table.kind === "IC" ? "IC" : "Báo giá + IC"}</strong>
              <p className="tf-ui-help">{selectedRows.slice(0, 4).map(row => `${row.rowType === "GROUP" ? "Nhóm" : "Hạng mục"} · cấp ${row.level}${row.parentRow ? ` · cha ${row.parentRow}` : ""}`).join("; ") || "Chưa chọn dòng"}{selectedRows.length > 4 ? "…" : ""}</p></td>
            <td data-label="Tin cậy / căn cứ"><span className="tabular-nums">{tierText(table.confidence, manual)}</span><p className="tf-ui-help">{proposalReason(table)}</p></td>
            <td data-label="Ô nguồn và xác nhận"><div className="space-y-1">{sourceCells.length ? sourceCells.map(cell => {
              const key = `${sheet.name}!${cell.address}`;
              return <div key={key}>{field.critical && cell.value !== null && cell.value !== "" && !cell.formula ?
                <label className="block"><input id={`confirm-${safeId(key)}`} type="checkbox" checked={confirmed.includes(key)} onChange={event => confirmCell(key, event.target.checked)} /> <span className="tf-ai-tech">{key}</span> · {cell.value} · Bắt buộc xác nhận</label> :
                <span><span className="tf-ai-tech">{key}</span> · {cell.formula ? "Công thức (chỉ tham khảo)" : cell.value ?? "Trống"}</span>}</div>;
            }) : "—"}</div></td></tr>;
        })}</tbody></table></div></details>
        <details id={`mapping-rows-${index}`} tabIndex={-1} className="ai-excel-review-section"><summary>Dòng và cấp hạng mục · {selectedRows.length}/{table.rows.length} dòng</summary><div className="space-y-3 pt-3">{table.rows.map(row => <div key={row.row} className="ai-excel-row-editor grid gap-2 sm:grid-cols-5">
          <label><input type="checkbox" checked={row.selected} disabled={sheet.hiddenRows.includes(row.row)} onChange={event => update(index, { rows: table.rows.map(item => item.row === row.row ? { ...item, selected: event.target.checked } : item) })} /> Nhập dòng {row.row}</label>
          <span className="tf-ai-tech">{sheet.name}!{row.row} · {sheet.cells.filter(cell => cell.row === row.row).slice(0, 3).map(cell => `${cell.address}: ${cell.formula ? "Công thức" : cell.value ?? ""}`).join(" · ")}</span>
          <label>Loại<select className="tf-field" value={row.rowType} onChange={event => update(index, { rows: table.rows.map(item => item.row === row.row ? { ...item, rowType: event.target.value as RowDraft["rowType"] } : item) })}><option value="ITEM">Hạng mục</option><option value="GROUP">Nhóm</option></select></label>
          <label>Cấp<select className="tf-field" value={row.level} onChange={event => update(index, { rows: table.rows.map(item => item.row === row.row ? { ...item, level: Number(event.target.value) as RowDraft["level"] } : item) })}><option value={1}>1</option><option value={2}>2</option><option value={3}>3</option></select></label>
          <label>Dòng cha<input className="tf-field" type="number" value={row.parentRow ?? ""} onChange={event => update(index, { rows: table.rows.map(item => item.row === row.row ? { ...item, parentRow: event.target.value ? Number(event.target.value) : null } : item) })} /></label>
          {!row.selected && <span className="sm:col-span-5">Chưa nhập: {rowReason(sheet, row.row)} · {sheet.name}!{row.row}</span>}
        </div>)}</div></details>
        <p className="tf-ui-help">Xác nhận ô trọng yếu · Lấy nguyên từ ô nguồn. Ô công thức chỉ để tham khảo và không thể nhập.</p>
      </fieldset>;
    })}
    {stage.manualSheets.length > 1 && tables.length === 1 && <Button variant="secondary" onClick={() => setTables(current => [...current, makeTable(stage.manualSheets.find(sheet => sheet.name !== current[0].sheet)!)])}>Thêm bảng thứ hai</Button>}
    {tables.length > 1 && <Button variant="secondary" onClick={() => setTables(current => current.slice(0, 1))}>Bỏ bảng thứ hai</Button>}
    <details className="ai-excel-review-section"><summary>Dòng và cột không nhập</summary><ul className="list-disc space-y-2 pl-5 pt-3">
      {stage.manualSheets.flatMap(sheet => sheet.observations.map(note => ({ sheet: sheet.name, note }))).map((item, index) => <li key={index}><span className="tf-ai-tech">{item.sheet}</span>: {observationText(item.note)}</li>)}
      {tables.flatMap(table => { const sheet = stage.manualSheets.find(item => item.name === table.sheet)!; return table.rows.filter(row => !row.selected).map(row => ({ locator: `${sheet.name}!${row.row}`, reason: rowReason(sheet, row.row) })); }).map((item, index) => <li key={`excluded-${index}`}><span className="tf-ai-tech">{item.locator}</span>: {item.reason}</li>)}
    </ul></details>
    {error && <Alert ref={errorRef} tabIndex={-1} tone="danger" title="Cần hoàn thiện ánh xạ">{error.message}{error.targetId && <div className="mt-2"><button type="button" className="tf-link" onClick={() => document.getElementById(error.targetId!)?.focus()}>{error.targetLabel ?? "Đi tới vị trí cần sửa"}</button></div>}</Alert>}
    <Button onClick={apply} loading={pending && pendingAction === "APPLY"} loadingLabel="Đang tạo bản xem trước…" disabled={pending}>Xem trước từ ánh xạ đã rà soát</Button>
  </section>;
}
