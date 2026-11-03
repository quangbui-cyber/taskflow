"use client";
import type { IcLine } from "@/lib/costflow/types";
import { displayMoney } from "@/lib/costflow/money";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Presentation";

export default function IcMobileList({ lines, editable, selectedIds, onSelect, onOpen }: {
  lines: (IcLine & { rawLine?: IcLine })[]; editable: boolean; selectedIds: string[];
  onSelect: (id: string) => void; onOpen: (line: IcLine) => void;
}) {
  return <div className="tf-ic-mobile-list" aria-label="Hạng mục IC">
    {lines.length === 0 && <p className="tf-ui-help">Không có hạng mục trong bộ lọc hiện tại.</p>}
    {lines.map((line, index) => <article key={line.id} className="tf-ic-mobile-item">
      <div className="flex items-start gap-2">
        {editable && <input type="checkbox" aria-label={`Chọn hạng mục ${index + 1}: ${line.description}`} checked={selectedIds.includes(line.id)} onChange={() => onSelect(line.id)} />}
        <h3 className="min-w-0 flex-1 font-semibold">{line.description || "Hạng mục chưa có tên"}</h3>
      </div>
      <p className="mt-2 text-sm">Gồm VAT: <strong>{line.cost ? displayMoney(line.cost.gross) : "Chưa đủ dữ liệu"}</strong></p>
      <p className="tf-ui-help">Trước VAT: {line.cost ? displayMoney(line.cost.net) : "Chưa đủ dữ liệu"}</p>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <Badge tone={line.evidenceIds?.length ? "success" : "warning"}>{line.evidenceIds?.length ? `${line.evidenceIds.length} file minh chứng` : "Cần file trước khi gửi"}</Badge>
        <Button variant="secondary" size="sm" onClick={() => onOpen(line.rawLine ?? line)}>{editable ? "Sửa hạng mục" : "Xem hạng mục"}</Button>
      </div>
    </article>)}
  </div>;
}
