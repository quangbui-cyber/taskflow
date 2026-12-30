"use client";
import { Button } from "@/components/ui/Button";

export function PaymentEntry({ kind, disabled, onChange }: { kind: string; disabled?: boolean; onChange: (kind: string) => void }) {
  return <fieldset className="space-y-2"><legend className="tf-label">Bạn cần lập hồ sơ gì?</legend>
    <div className="flex flex-wrap gap-2">{[["ADVANCE", "Tạm ứng"], ["REIMBURSEMENT", "Hoàn ứng / Nhân sự tự chi"], ["VENDOR_PAYMENT", "Thanh toán NCC"]].map(([value, label]) =>
      <Button key={value} size="sm" variant={kind === value ? "primary" : "secondary"} disabled={disabled} aria-pressed={kind === value} onClick={() => onChange(value)}>{label}</Button>)}</div>
  </fieldset>;
}
