"use client";
import type { MarginResult } from "@/lib/costflow/money";
import type { IcLine } from "@/lib/costflow/types";
import { displayMoney } from "@/lib/costflow/money";
import { Button } from "@/components/ui/Button";
import { Badge, Table } from "@/components/ui/Presentation";

export default function IcMobileList({ lines, editable, selectedIds, onSelect, onOpen, vendorNames = {}, comparisons = {}, onSelectAll, allSelected = false }: {
  vendorNames?: Record<string, string>;
  comparisons?: Record<string, { saleNet: string | null; quotationNumber: number; margin: MarginResult | null } | null>;
  onSelectAll?: () => void; allSelected?: boolean;
  lines: (IcLine & { rawLine?: IcLine; isAutoQty?: boolean; isAutoUnit?: boolean })[]; editable: boolean; selectedIds: string[];
  onSelect: (id: string) => void; onOpen: (line: IcLine) => void;
}) {
  return <><div className="tf-ic-working-table"><Table caption="Hạng mục IC: số lượng, đơn giá, tổng tiền và NCC" hideCaption>
    <thead><tr><th scope="col">{editable && onSelectAll && <input className="mr-2" type="checkbox" aria-label="Chọn tất cả hạng mục đang hiển thị" checked={allSelected} onChange={onSelectAll} />}Hạng mục</th><th scope="col">SL × Ngày</th><th scope="col">Đơn giá</th><th scope="col">Thành tiền IC</th><th scope="col">Báo giá đối chiếu</th><th scope="col">Lãi gộp dự kiến</th><th scope="col">NCC</th><th scope="col">Minh chứng</th><th scope="col"><span className="sr-only">Chi tiết</span></th></tr></thead>
    <tbody>{lines.map((line, index) => { const comparison = comparisons[line.id]; return <tr key={line.id}>
      <td><div className="flex items-start gap-2">{editable && <input type="checkbox" aria-label={`Chọn dòng ${index + 1}: ${line.description}`} checked={selectedIds.includes(line.id)} onChange={() => onSelect(line.id)} />}<span><strong>{line.description || "Hạng mục chưa có tên"}</strong><span className="tf-ui-help block">{line.unit || "Chưa có đơn vị"}{line.isAutoUnit ? " · Theo báo giá" : ""}</span>{line.internalNotes && <span className="tf-ui-help block mt-1">Lưu ý: {line.internalNotes}</span>}</span></div></td>
      <td>{line.quantity || "—"} × {line.days || "—"}{line.isAutoQty && <span className="tf-ui-help block">SL theo báo giá</span>}</td>
      <td>{line.unitPrice ? displayMoney(line.unitPrice) : "—"}<span className="tf-ui-help block">{line.basis === "GROSS" ? "Gồm VAT" : "Trước VAT"}</span></td>
      <td><strong>{line.cost ? displayMoney(line.cost.net) : "Chưa đủ dữ liệu"}</strong><span className="tf-ui-help block">Trước VAT</span>{line.cost && <span className="tf-ui-help block mt-1">Gồm VAT: {displayMoney(line.cost.gross)}</span>}</td>
      <td>{comparison ? <><strong>{comparison.saleNet !== null ? displayMoney(comparison.saleNet) : "Chưa đủ dữ liệu"}</strong><span className="tf-ui-help block">Trước VAT · BG-{comparison.quotationNumber}</span></> : <span className="tf-ui-help">Chi phí riêng / chưa đối chiếu</span>}</td>
      <td>{comparison?.margin ? <span className={comparison.margin.isPositive ? "" : "text-[var(--danger)]"}><strong>{comparison.margin.marginDisplay}</strong><span className="tf-ui-help block">{comparison.margin.percentDisplay} · Trước VAT</span></span> : <span className="tf-ui-help">Chưa đủ dữ liệu</span>}</td>
      <td>{line.vendorId ? vendorNames[line.vendorId] ?? "NCC cần đối chiếu" : "Chưa gắn NCC"}</td>
      <td>{line.evidenceIds?.length ? `${line.evidenceIds.length} file` : <><Badge tone="warning">Cần file</Badge>{line.evidenceReason && <span className="tf-ui-help block mt-1">Lý do: {line.evidenceReason}</span>}</>}</td>
      <td><Button variant="secondary" size="sm" onClick={() => onOpen(line.rawLine ?? line)}>{editable ? "Sửa" : "Xem"}</Button></td>
    </tr>; })}</tbody>
  </Table>{lines.length === 0 && <p className="tf-ui-help py-3">Không có hạng mục trong bộ lọc hiện tại.</p>}</div><div className="tf-ic-mobile-list tf-ic-compact-list" aria-label="Hạng mục IC">
    {editable && onSelectAll && <label className="flex items-center gap-2 py-2 text-sm"><input type="checkbox" checked={allSelected} onChange={onSelectAll} />Chọn tất cả hạng mục đang hiển thị</label>}
    {lines.length === 0 && <p className="tf-ui-help">Không có hạng mục trong bộ lọc hiện tại.</p>}
    {lines.map((line, index) => { const comparison = comparisons[line.id]; return <article key={line.id} className="tf-ic-mobile-item">
      <div className="flex items-start gap-2">
        {editable && <input type="checkbox" aria-label={`Chọn hạng mục ${index + 1}: ${line.description}`} checked={selectedIds.includes(line.id)} onChange={() => onSelect(line.id)} />}
        <h3 className="min-w-0 flex-1 font-semibold">{line.description || "Hạng mục chưa có tên"}</h3>
      </div>
      {line.internalNotes && <p className="tf-ui-help mt-1">Lưu ý: {line.internalNotes}</p>}
      <p className="tf-ui-help mt-1">{line.quantity || "—"} {line.unit} × {line.days || "—"} ngày · {line.vendorId ? vendorNames[line.vendorId] ?? "NCC cần đối chiếu" : "Chưa gắn NCC"}{line.isAutoQty || line.isAutoUnit ? " · Có dữ liệu theo báo giá" : ""}</p>
      <p className="mt-2 text-sm">Trước VAT: <strong>{line.cost ? displayMoney(line.cost.net) : "Chưa đủ dữ liệu"}</strong></p>
      {line.cost && <p className="tf-ui-help">Gồm VAT: {displayMoney(line.cost.gross)}</p>}
      {comparison && <p className="tf-ui-help mt-1">BG-{comparison.quotationNumber} · Trước VAT: {comparison.saleNet !== null ? displayMoney(comparison.saleNet) : "Chưa đủ dữ liệu"}<br />Lãi gộp dự kiến: {comparison.margin ? `${comparison.margin.marginDisplay} · ${comparison.margin.percentDisplay}` : "Chưa đủ dữ liệu"}</p>}
      {!line.evidenceIds?.length && line.evidenceReason && <p className="tf-ui-help mt-1">Lý do chưa có file: {line.evidenceReason}</p>}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        {line.evidenceIds?.length ? <span className="tf-ui-help">{line.evidenceIds.length} file minh chứng</span> : <Badge tone="warning">Cần file trước khi gửi</Badge>}
        <Button variant="secondary" size="sm" onClick={() => onOpen(line.rawLine ?? line)}>{editable ? "Sửa hạng mục" : "Xem hạng mục"}</Button>
      </div>
    </article>; })}
  </div></>;
}
