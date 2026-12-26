"use client";

import { useEffect, useState, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Search } from "lucide-react";

export default function WorkloadFilters({ teams }: { teams: { id: string; label: string }[] }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [q, setQ] = useState(params.get("q") ?? "");
  const [pending, startTransition] = useTransition();

  function update(key: string, value: string | null) {
    const next = new URLSearchParams(params.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    startTransition(() => router.replace(`${pathname}${next.size ? `?${next}` : ""}`, { scroll: false }));
  }

  useEffect(() => {
    const current = params.get("q") ?? "";
    if (q === current) return;
    const timer = setTimeout(() => update("q", q.trim() || null), 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  return (
    <div className="mt-4 flex flex-wrap items-center gap-2" aria-busy={pending}>
      <label className="relative min-w-[200px] flex-1 sm:max-w-xs">
        <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" aria-hidden="true" />
        <input value={q} onChange={(event) => setQ(event.target.value)} placeholder="Tìm dự án" className="tf-field !min-h-9 !pl-9 text-sm" aria-label="Tìm dự án" />
      </label>
      <select value={params.get("team") ?? ""} onChange={(event) => update("team", event.target.value || null)} className="tf-field !min-h-9 !w-auto text-sm" aria-label="Team">
        <option value="">Mọi team</option>
        {teams.map((team) => (
          <option key={team.id} value={team.id}>{team.label}</option>
        ))}
      </select>
      <select value={params.get("status") ?? "ON_PROCESS"} onChange={(event) => update("status", event.target.value === "ON_PROCESS" ? null : event.target.value)} className="tf-field !min-h-9 !w-auto text-sm" aria-label="Trạng thái dự án">
        <option value="ON_PROCESS">Đang chạy</option>
        <option value="PENDING">Tạm dừng</option>
        <option value="ALL">Đang chạy và tạm dừng</option>
      </select>
      <label className="inline-flex min-h-9 items-center gap-2 rounded-[10px] px-2 text-sm text-zinc-700">
        <input type="checkbox" checked={params.get("forecast") === "1"} onChange={(event) => update("forecast", event.target.checked ? "1" : null)} className="h-4 w-4 accent-zinc-900" />
        Gồm Bidding
      </label>
    </div>
  );
}
