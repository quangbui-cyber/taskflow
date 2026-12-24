"use client";

import type { BalanceProject } from "@/lib/workload/balance";
import { intensityLabels, roleLabels, type ParticipationFormRow } from "@/lib/workload/forms";
import { formatRange } from "@/lib/workload/timelineDates";
import { X } from "lucide-react";

export function ParticipationSummary({ person }: { person: BalanceProject["people"][number] }) {
  return (
    <li className="min-w-0 border-l border-zinc-200 pl-3">
      <div className="break-words text-sm font-medium text-zinc-900">{person.name} <span className="text-xs font-normal text-zinc-500">· {person.requiredLevel}</span></div>
      {person.segments.length ? <ul className="mt-1 space-y-1 text-xs text-zinc-600">
        {person.segments.map((row) => <li key={row.startsOn}>
          {formatRange(row.startsOn, row.endsOn)} · {roleLabels[row.sizingRole]} · {intensityLabels[row.intensity]}
        </li>)}
      </ul> : <div className="mt-1 text-xs text-zinc-500">Chưa có lịch trong kỳ</div>}
    </li>
  );
}

export default function ParticipationTimeline({
  legend, rows, onChange, emptyRow,
}: {
  legend: string;
  rows: ParticipationFormRow[];
  onChange: (rows: ParticipationFormRow[]) => void;
  emptyRow: ParticipationFormRow;
}) {
  function update(index: number, key: keyof ParticipationFormRow, value: string) {
    onChange(rows.map((row, i) => i === index ? { ...row, [key]: value } : row));
  }
  return (
    <fieldset className="min-w-0 space-y-3">
      <legend className="mb-2 text-sm font-semibold text-zinc-900">{legend}</legend>
      {rows.map((row, i) => (
        <div key={i} className="grid min-w-0 gap-3 rounded-[10px] border border-zinc-200 p-3 sm:grid-cols-2">
          <label className="min-w-0 text-xs text-zinc-600">Từ ngày <input type="date" required className="tf-field mt-1 w-full min-w-0" value={row.startsOn} onChange={(e) => update(i, "startsOn", e.target.value)} /></label>
          <label className="min-w-0 text-xs text-zinc-600">Đến ngày <input type="date" required className="tf-field mt-1 w-full min-w-0" value={row.endsOn} onChange={(e) => update(i, "endsOn", e.target.value)} /></label>
          <label className="min-w-0 text-xs text-zinc-600">Vai trò <select className="tf-field mt-1 w-full" value={row.sizingRole} onChange={(e) => update(i, "sizingRole", e.target.value)}>{Object.entries(roleLabels).map(([key, text]) => <option key={key} value={key}>{text}</option>)}</select></label>
          <label className="min-w-0 text-xs text-zinc-600">Mức <select className="tf-field mt-1 w-full" value={row.intensity} onChange={(e) => update(i, "intensity", e.target.value)}>{Object.entries(intensityLabels).map(([key, text]) => <option key={key} value={key}>{text}</option>)}</select></label>
          <label className="min-w-0 text-xs text-zinc-600">Hệ số <input type="number" min="0.0001" step="0.0001" required className="tf-field mt-1 w-full" value={row.factor} onChange={(e) => update(i, "factor", e.target.value)} /></label>
          {(row.factor !== "1" || row.reason) && <label className="min-w-0 text-xs text-zinc-600">Lý do điều chỉnh <input required maxLength={2_000} className="tf-field mt-1 w-full" value={row.reason} onChange={(e) => update(i, "reason", e.target.value)} /></label>}
          {rows.length > 1 && <button type="button" className="tf-icon-button justify-self-start" onClick={() => onChange(rows.filter((_, j) => i !== j))} aria-label={`Bỏ khoảng ngày ${i + 1}`}><X size={14} aria-hidden="true" /></button>}
        </div>
      ))}
      <button type="button" className="tf-button-secondary" onClick={() => onChange([...rows, { ...emptyRow, startsOn: "", endsOn: "" }])}>Thêm khoảng ngày</button>
    </fieldset>
  );
}
