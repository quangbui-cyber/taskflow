"use client";
import { useState } from "react";
import { Input } from "@/components/ui/Field";
import { validateLiquidationAmounts } from "@/lib/costflow/customerAccounting";

export function LiquidationAmountFields() {
  const [net, setNet] = useState("");
  const [vat, setVat] = useState("");
  const gross = /^\d+$/.test(net) && /^\d+$/.test(vat) ? (BigInt(net) + BigInt(vat)).toString() : "";
  let error: string | undefined;
  if (gross) { try { validateLiquidationAmounts({ netAmount: net, vatAmount: vat, grossAmount: gross }); } catch { error = "Tổng gồm VAT phải lớn hơn 0. Đối chiếu số tiền trên biên bản."; } }
  return <>
    <Input name="netAmount" label="Trước VAT (VND)" value={net} onChange={e => setNet(e.target.value)} inputMode="numeric" pattern="[0-9]+" required />
    <Input name="vatAmount" label="VAT (VND)" value={vat} onChange={e => setVat(e.target.value)} inputMode="numeric" pattern="[0-9]+" required hint="Nhập theo biên bản đã ký; không áp dụng thuế suất mặc định." />
    <Input name="grossAmount" label="Gồm VAT (VND)" value={gross} readOnly required error={error} hint="Tự cộng giá trị trước VAT và VAT; máy chủ kiểm tra lại khi lưu." />
  </>;
}
