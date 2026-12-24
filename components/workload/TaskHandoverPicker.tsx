"use client";

import { useState, useTransition } from "react";
import { readHandoverChoicesAction } from "@/app/workload/actions";
import type { HandoverChoices } from "@/lib/workload/balanceWeekly";
import { formatDayMonth } from "@/lib/workload/timelineDates";

export default function TaskHandoverPicker({
  programId, scopeId, recipient, on, selection, onChange,
}: {
  programId: string; scopeId: string; recipient: string; on: string;
  selection: HandoverChoices; onChange: (choices: HandoverChoices) => void;
}) {
  const [choices, setChoices] = useState<HandoverChoices | null>(null);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();

  function load() {
    setError("");
    start(async () => {
      try {
        const result = await readHandoverChoicesAction(programId, scopeId);
        if (result.ok) setChoices(result.value);
        else setError(result.message);
      } catch { setError("Chưa tải được việc để bàn giao."); }
    });
  }

  return <fieldset className="space-y-2 rounded-[10px] border border-zinc-200 p-3">
    <legend className="px-1 text-sm font-semibold">Việc cần bàn giao</legend>
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    {choices === null ? <button type="button" className="tf-button-secondary" disabled={pending} onClick={load}>Chọn việc bàn giao</button> : (
      <div className="max-h-48 space-y-2 overflow-y-auto">
        {!choices.length && <p className="text-sm text-zinc-600">Chưa có việc đủ quyền để chọn.</p>}
        {choices.map((item) => <label key={item.id} className="flex items-start gap-2 text-sm text-zinc-700">
          <input type="checkbox" className="mt-1" checked={selection.some(({ id }) => id === item.id)} onChange={(e) => {
            onChange(e.target.checked ? [...selection, item] : selection.filter(({ id }) => id !== item.id));
          }} />
          <span className="min-w-0 break-words">{item.title} · {item.assignee ?? "Chưa gán"} → {recipient} · {formatDayMonth(on)}</span>
        </label>)}
      </div>
    )}
  </fieldset>;
}
