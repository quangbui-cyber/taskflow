"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { SHARED_FILTER_KEYS } from "@/lib/workload/portfolioParams";

// Stage A chỉ có hai màn thật; ba màn còn lại mở ở Stage B, không đặt link giả.
const TABS = [
  { href: "/workload", label: "Tổng quan" },
  { href: "/workload/schedule", label: "Lịch dự án" },
];

export default function WorkloadTabs() {
  const pathname = usePathname();
  const params = useSearchParams();
  const shared = new URLSearchParams();
  for (const key of SHARED_FILTER_KEYS) {
    const value = params.get(key);
    if (value) shared.set(key, value);
  }
  const query = shared.toString();
  return (
    <nav className="tf-scroll-tabs mt-4 flex gap-1 border-b border-zinc-200" aria-label="Màn Điều phối">
      {TABS.map((tab) => {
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
