"use client";
import type { IcLine } from "@/lib/costflow/types";
import { displayMoney } from "@/lib/costflow/money";
import { Button } from "@/components/ui/Button";
import { Badge, Table } from "@/components/ui/Presentation";

export default function IcMobileList({ lines, editable, selectedIds, onSelect, onOpen, vendorNames = {} }: {
  vendorNames?: Record<string, string>;
  lines: (IcLine & { rawLine?: IcLine })[]; editable: boolean; selectedIds: string[];
  onSelect: (id: string) => void; onOpen: (line: IcLine) => void;
}) {
  return <><div className="tf-ic-working-table"><Table caption="Hạng mục IC: số lượng, đơn giá, tổng tiền và NCC" hideCaption>
    <thead><tr><th scope="col">Hạng mục</th><th scope="col">SL × Ngày</th><th scope="col">Đơn giá</th><th scope="col">Trước VAT</th><th scope="col">NCC</th><th scope="col">Minh chứng</th><th scope="col"><span className="sr-only">Chi tiết</span></th></tr></thead>
    <tbody>{lines.map((line, index) => <tr key={line.id}>
      <td><div className="flex items-start gap-2">{editable && <input type="checkbox" aria-label={`Chọn dòng ${index + 1}: ${line.description}`} checked={selectedIds.includes(line.id)} onChange={() => onSelect(line.id)} />}<span><strong>{line.description || "Hạng mục chưa có tên"}</strong><span className="tf-ui-help block">{line.unit || "Chưa có đơn vị"}</span></span></div></td>
      <td>{line.quantity || "—"} × {line.days || "—"}</td>
      <td>{line.unitPrice ? displayMoney(line.unitPrice) : "—"}<span className="tf-ui-help block">{line.basis === "GROSS" ? "Gồm VAT" : "Trước VAT"}</span></td>
      <td className="font-semibold">{line.cost ? displayMoney(line.cost.net) : "Chưa đủ dữ liệu"}</td>
      <td>{line.vendorId ? vendorNames[line.vendorId] ?? "NCC cần đối chiếu" : "Chưa gắn NCC"}</td>
      <td>{line.evidenceIds?.length ? `${line.evidenceIds.length} file` : <Badge tone="warning">Cần file</Badge>}</td>
      <td><Button variant="secondary" size="sm" onClick={() => onOpen(line.rawLine ?? line)}>{editable ? "Sửa" : "Xem"}</Button></td>
    </tr>)}</tbody>
  </Table>{lines.length === 0 && <p className="tf-ui-help py-3">Không có hạng mục trong bộ lọc hiện tại.</p>}</div><div className="tf-ic-mobile-list tf-ic-compact-list" aria-label="Hạng mục IC">
    {lines.length === 0 && <p className="tf-ui-help">Không có hạng mục trong bộ lọc hiện tại.</p>}
    {lines.map((line, index) => <article key={line.id} className="tf-ic-mobile-item">
      <div className="flex items-start gap-2">
        {editable && <input type="checkbox" aria-label={`Chọn hạng mục ${index + 1}: ${line.description}`} checked={selectedIds.includes(line.id)} onChange={() => onSelect(line.id)} />}
        <h3 className="min-w-0 flex-1 font-semibold">{line.description || "Hạng mục chưa có tên"}</h3>
      </div>
      <p className="tf-ui-help mt-1">{line.quantity || "—"} {line.unit} × {line.days || "—"} ngày · {line.vendorId ? vendorNames[line.vendorId] ?? "NCC cần đối chiếu" : "Chưa gắn NCC"}</p>
      <p className="mt-2 text-sm">Trước VAT: <strong>{line.cost ? displayMoney(line.cost.net) : "Chưa đủ dữ liệu"}</strong></p>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        {line.evidenceIds?.length ? <span className="tf-ui-help">{line.evidenceIds.length} file minh chứng</span> : <Badge tone="warning">Cần file trước khi gửi</Badge>}
        <Button variant="secondary" size="sm" onClick={() => onOpen(line.rawLine ?? line)}>{editable ? "Sửa hạng mục" : "Xem hạng mục"}</Button>
      </div>
    </article>)}
  </div></>;
}
