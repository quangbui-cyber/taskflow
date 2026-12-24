"use client";

import type { ReactNode } from "react";

export const field = "tf-field mt-1 w-full min-w-0";
export const numberOrNull = (text: string) => text.trim() ? Number(text) : null;
export const valueLabel = (value: number | null | undefined) => value == null ? "Chưa cấu hình" : String(value);

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block min-w-0 text-xs text-zinc-600">{label}{children}</label>;
}

export function SettingsSection({ title, children }: { title: string; children: ReactNode }) {
  return <section className="min-w-0 space-y-3 rounded-[14px] border border-zinc-200 bg-white p-4 sm:p-5">
    <h3 className="text-sm font-semibold text-zinc-950">{title}</h3>{children}
  </section>;
}

export function NumberInput({ value, onChange, integer }: { value: number | null | undefined; onChange: (value: number | null) => void; integer?: boolean }) {
  return <input type="number" min="0" step={integer ? "1" : "any"} placeholder="Chưa cấu hình" className={field} value={value ?? ""} onChange={(e) => onChange(numberOrNull(e.target.value))} />;
}

