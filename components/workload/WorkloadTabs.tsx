"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { SHARED_FILTER_KEYS } from "@/lib/workload/portfolioParams";

const TABS = [
  { href: "/workload", label: "Tổng quan" },
  { href: "/workload/schedule", label: "Lịch dự án" },
];

const PLANNING_TABS = [
  { href: "/workload/balance", label: "Cân tải" },
  { href: "/workload/levels", label: "Nhu cầu theo cấp" },
  { href: "/workload/settings", label: "Cấu hình" },
];

export default function WorkloadTabs({ planning }: { planning: boolean }) {
  const tabs = planning ? [...TABS, ...PLANNING_TABS] : TABS;
  const pathname = usePathname();
  const params = useSearchParams();
  const shared = new URLSearchParams();
  for (const key of SHARED_FILTER_KEYS) {
    const value = params.get(key);
    if (value) shared.set(key, value);
  }
  const month = planning ? params.get("month") : null;
  if (month) shared.set("month", month);
  const query = shared.toString();
  return (
    <nav className="tf-scroll-tabs mt-4 flex gap-1 border-b border-zinc-200" aria-label="Màn Điều phối">
      {tabs.map((tab) => {
        const active = pathname === tab.href;
        return (
          <Link
            key={tab.href}
            href={query ? `${tab.href}?${query}` : tab.href}
            prefetch={false}
            aria-current={active ? "page" : undefined}
            className={`-mb-px shrink-0 border-b-2 px-3 py-2.5 text-sm transition-colors ${
              active ? "border-brand-500 font-semibold text-zinc-950" : "border-transparent text-zinc-500 hover:text-zinc-900"
            }`}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
