"use client";
import type { ActualCostReadLine } from "@/lib/costflow/actualCostReadModel";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Presentation";
import { displayMoney } from "@/lib/costflow/money";
export function AcMobileList({ items, selectedIds, toggleSelect, recipient, onSelectLine }: { items: ActualCostReadLine[]; selectedIds: Set<string>; toggleSelect: (id:string)=>void; recipient: (key:string)=>string; onSelectLine: (line:ActualCostReadLine)=>void }) {
  return <>
                {items.map(line => (
                  <article key={line.id} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-3 min-w-0">
                    <div className="flex items-start gap-3">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(line.id)}
                        onChange={() => toggleSelect(line.id)}
                        aria-label={`Chọn ${line.description}`}
                        className="h-5 w-5 mt-1 shrink-0"
                      />
                      <div className="min-w-0 flex-1">
                        <h4 className="text-sm font-semibold break-words">{line.description}</h4>
                        <p className="text-xs text-[var(--text-secondary)] break-words">{recipient(line.recipientKey)}</p>
                      </div>
                    </div>
                    <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
                      <div><dt className="text-[var(--text-secondary)]">SL × Ngày · Đơn vị</dt><dd>{line.quantity ?? "—"} × {line.days ?? "—"} {line.unit ?? ""}</dd></div>
                      <div><dt className="text-[var(--text-secondary)]">Đơn giá</dt><dd>{line.unitPrice ? displayMoney(line.unitPrice) : "—"}</dd></div>
                      <div><dt className="text-[var(--text-secondary)]">Trước VAT</dt><dd>{line.cost ? displayMoney(line.cost.net) : "Chưa đủ dữ liệu"}</dd></div>
                      <div><dt className="text-[var(--text-secondary)]">VAT</dt><dd>{line.cost ? displayMoney(line.cost.vat) : "Chưa đủ dữ liệu"}</dd></div>
                      <div><dt className="text-[var(--text-secondary)]">Gồm VAT</dt><dd className="font-semibold">{displayMoney(line.cost?.gross ?? line.amount)}</dd></div>
                      <div><dt className="text-[var(--text-secondary)]">Chứng từ</dt><dd>{line.evidence.length} file</dd></div>
                    </dl>
                    <div className="flex flex-wrap gap-2">
                      <Badge tone={line.internalStatus === "ACCOUNT_REVIEWED" ? "success" : line.internalStatus === "NEEDS_INFO" ? "warning" : "info"}>
                        {line.internalStatus === "ACCOUNT_REVIEWED" ? "Account đã kiểm tra" : line.internalStatus === "NEEDS_INFO" ? "Cần bổ sung" : "Chờ Account kiểm tra"}
                      </Badge>
                      {line.missingEvidenceWarnings.length > 0 && <Badge tone="warning">Cần bổ sung chứng từ</Badge>}
                    </div>
                    <Button type="button" size="sm" variant="secondary" onClick={() => onSelectLine(line)} className="min-h-11 w-full">Xem và sửa khoản chi</Button>
                  </article>
                ))}

  </>;
}
