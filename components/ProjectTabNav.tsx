import Link from "next/link";
import type { ReactNode } from "react";

export type ProjectTabKey = "info" | "kanban" | "gantt" | "tasks" | "costflow" | "members" | "finance" | "files" | "ai";

/** Thanh tab dùng chung cho trang dự án và trang CostFlow của dự án. */
export default function ProjectTabNav({
  projectId,
  active,
  showGantt,
  showCostflow,
  showFinance,
  memberCount,
  fileCount,
  showAi = false,
  end,
}: {
  projectId: string;
  active: ProjectTabKey | null;
  /** Bật Điều phối thì Kanban và Gantt là hai tab, tắt thì gộp thành một tab Task. */
  showGantt: boolean;
  /** Bật CostFlow cho tài khoản đang xem. */
  showCostflow: boolean;
  showFinance: boolean;
  memberCount?: number;
  fileCount?: number;
  /** Chỉ hiện tab AI khi người dùng có quyền đọc AI của dự án. */
  showAi?: boolean;
  end?: ReactNode;
}) {
  const base = `/projects/${projectId}`;
  const tabs: { key: ProjectTabKey; href: string; label: string; count?: number }[] = [
    { key: "info", href: `${base}?tab=info`, label: "Thông tin" },
    ...(showGantt
      ? [
          { key: "kanban" as const, href: base, label: "Kanban" },
          { key: "gantt" as const, href: `${base}?view=gantt`, label: "Gantt" },
        ]
      : [{ key: "tasks" as const, href: base, label: "Task" }]),
    ...(showCostflow ? [{ key: "costflow" as const, href: `${base}/costflow`, label: "CostFlow" }] : []),
    { key: "members", href: `${base}?tab=members`, label: "Thành viên", count: memberCount },
    ...(showFinance ? [{ key: "finance" as const, href: `${base}?tab=finance`, label: "Tài chính" }] : []),
    { key: "files", href: `${base}?tab=files`, label: "Tài liệu", count: fileCount || undefined },
    ...(showAi ? [{ key: "ai" as const, href: `${base}/ai`, label: "AI" }] : []),
  ];

  return (
    <div className="flex items-center gap-3">
      <nav className="tf-scroll-tabs flex min-w-0 flex-1 gap-1" aria-label="Các tab của dự án">
        {tabs.map((item) => {
          const isActive = item.key === active;
          return (
            <Link
              key={item.key}
              href={item.href}
              aria-current={isActive ? "page" : undefined}
              className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium transition-colors ${
                isActive
                  ? "border-brand-500 text-zinc-950"
                  : "border-transparent text-zinc-500 hover:text-zinc-900"
              }`}
            >
              {item.label}
              {item.count !== undefined && (
                <span className="ml-1.5 text-xs text-zinc-400">{item.count}</span>
              )}
            </Link>
          );
        })}
      </nav>
      {end}
    </div>
  );
}
