import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AlertTriangle, CalendarClock, FolderKanban, UserX } from "lucide-react";
import WorkloadFilters from "@/components/workload/WorkloadFilters";
import ProgramRow from "@/components/workload/ProgramRow";
import EventCountdown from "@/components/workload/EventCountdown";
import { requireFeatureUser } from "@/lib/featureAccess";
import { workloadEnabled } from "@/lib/features";
import { stageAApi } from "@/lib/workload/stageAData";
import { parseWorkloadParams, type WorkloadSearchParams } from "@/lib/workload/portfolioParams";
import type { PortfolioFocus } from "@/lib/workload/stageAContract";
import { formatDayMonth } from "@/lib/workload/timelineDates";

const FOCUS_TITLE: Record<PortfolioFocus | "decision", string> = {
  decision: "Cần quyết định",
  running: "Dự án đang chạy",
  overdue: "Dự án có task quá hạn",
  launch7: "Triển khai trong 7 ngày tới",
  unassigned: "Dự án thiếu phân công",
};

export default async function WorkloadOverviewPage({ searchParams }: { searchParams: Promise<WorkloadSearchParams> }) {
  if (!workloadEnabled()) notFound();
  await requireFeatureUser("WORKLOAD");
  const params = await searchParams;
  const filters = parseWorkloadParams(params, { from: 0, to: 56 });
  const api = await stageAApi();
  const result = await api.getPortfolioOverview(filters).catch(() => ({ ok: false, message: "Chưa tải được tổng quan dự án" } as const));

  if (!result.ok) {
    return (
      <div className="mt-8 rounded-[14px] border border-red-100 bg-red-50 px-5 py-4 text-sm text-red-700" role="alert">
        {result.message}
        <Link href="/workload" className="ml-3 font-semibold underline">Thử lại</Link>
      </div>
    );
  }

  const data = result.data;
  const focus = filters.focus ?? "decision";
  const keep = new URLSearchParams();
  for (const key of ["team", "status", "q", "forecast"] as const) {
    const value = params[key];
    if (typeof value === "string" && value) keep.set(key, value);
  }
  const hrefFor = (next: PortfolioFocus | null) => {
    const query = new URLSearchParams(keep);
    if (next && next !== filters.focus) query.set("focus", next);
    return `/workload${query.size ? `?${query}` : ""}`;
  };

  const kpis: { key: PortfolioFocus; label: string; value: number; icon: typeof FolderKanban; tone: string }[] = [
    { key: "running", label: "Dự án đang chạy", value: data.kpis.running, icon: FolderKanban, tone: "text-zinc-900" },
    { key: "overdue", label: "Task quá hạn", value: data.kpis.overdueTasks, icon: AlertTriangle, tone: data.kpis.overdueTasks ? "text-red-600" : "text-zinc-900" },
    { key: "launch7", label: "Triển khai 7 ngày tới", value: data.kpis.launchingIn7Days, icon: CalendarClock, tone: "text-zinc-900" },
    { key: "unassigned", label: "Dự án thiếu phân công", value: data.kpis.missingAssignment, icon: UserX, tone: data.kpis.missingAssignment ? "text-amber-700" : "text-zinc-900" },
  ];

  return (
    <>
      <Suspense fallback={<div className="mt-4 h-9" />}>
        <WorkloadFilters teams={data.teams} />
      </Suspense>
      <p className="mt-3 text-xs text-zinc-500">Số liệu đến hôm nay, {formatDayMonth(data.asOf)}</p>

      <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {kpis.map(({ key, label, value, icon: Icon, tone }) => {
          const active = filters.focus === key;
          return (
            <Link
              key={key}
              href={hrefFor(key)}
              prefetch={false}
              scroll={false}
              aria-current={active ? "true" : undefined}
              className={`rounded-[14px] border bg-white p-4 shadow-sm transition-all duration-150 hover:-translate-y-0.5 hover:shadow-md ${
                active ? "border-brand-400 ring-2 ring-brand-400/25" : "border-zinc-200/80"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-zinc-500">{label}</span>
                <Icon size={16} className="text-zinc-400" aria-hidden="true" />
              </div>
              <p className={`mt-2 text-3xl font-semibold tabular-nums ${tone}`}>{value}</p>
            </Link>
          );
        })}
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <section className="rounded-[16px] border border-zinc-200/80 bg-white px-5 py-4 shadow-sm" aria-labelledby="focus-title">
          <div className="flex items-center justify-between gap-3">
            <h2 id="focus-title" className="text-base font-semibold text-zinc-900">
              {FOCUS_TITLE[focus]}
              <span className="ml-2 text-sm font-normal text-zinc-400">{data.focusList.length}</span>
            </h2>
            {filters.focus && (
              <Link href={hrefFor(null)} prefetch={false} scroll={false} className="text-sm font-medium text-zinc-500 hover:text-zinc-900">
                Cần quyết định
              </Link>
            )}
          </div>
          {data.focusList.length === 0 ? (
            <p className="py-10 text-center text-sm text-zinc-500">
              {focus === "decision" ? "Không có dự án nào cần quyết định lúc này" : "Không có dự án khớp bộ lọc"}
            </p>
          ) : (
            <ul className="mt-1 divide-y divide-zinc-100">
              {data.focusList.map((program) => (
                <ProgramRow key={program.key} program={program} asOf={data.asOf} />
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-[16px] border border-zinc-200/80 bg-white px-5 py-4 shadow-sm" aria-labelledby="upcoming-title">
          <h2 id="upcoming-title" className="text-base font-semibold text-zinc-900">Sắp triển khai</h2>
          {data.upcoming.length === 0 ? (
            <p className="py-10 text-center text-sm text-zinc-500">Chưa có sự kiện sắp tới</p>
          ) : (
            <ol className="mt-2 space-y-1">
              {data.upcoming.map((program) => {
                const eventDate = program.eventDate;
                if (!eventDate) return null;
                const body = (
                  <>
                    <span className="flex w-12 shrink-0 flex-col items-center rounded-[10px] bg-zinc-50 py-1.5">
                      <span className="text-sm font-semibold tabular-nums text-zinc-900">{formatDayMonth(eventDate)}</span>
                      <span className="text-[10px]"><EventCountdown asOf={data.asOf} date={eventDate} /></span>
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-zinc-800">{program.name}</span>
                      <span className="block truncate text-xs text-zinc-500">{program.teamLabel ?? "Chưa gán team"}</span>
                    </span>
                  </>
                );
                return (
                  <li key={program.key}>
                    {program.sourceHref ? (
                      <Link href={program.sourceHref} prefetch={false} className="flex items-center gap-3 rounded-[10px] p-1.5 transition-colors hover:bg-zinc-50">
                        {body}
                      </Link>
                    ) : (
                      <div className="flex items-center gap-3 p-1.5">{body}</div>
                    )}
                  </li>
                );
              })}
            </ol>
          )}
        </section>
      </div>
    </>
  );
}
