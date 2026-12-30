import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import WorkloadFilters from "@/components/workload/WorkloadFilters";
import CompanySchedule from "@/components/workload/CompanySchedule";
import { requireFeatureUser } from "@/lib/featureAccess";
import { workloadEnabled } from "@/lib/features";
import { stageAApi } from "@/lib/workload/stageAData";
import { parseWorkloadParams, type WorkloadSearchParams } from "@/lib/workload/portfolioParams";
import { addDays, diffDays } from "@/lib/workload/timelineDates";

export default async function WorkloadSchedulePage({ searchParams }: { searchParams: Promise<WorkloadSearchParams> }) {
  if (!workloadEnabled()) notFound();
  await requireFeatureUser("WORKLOAD");
  const params = await searchParams;
  const filters = parseWorkloadParams(params, { from: -7, to: 55 });
  const api = await stageAApi();
  const result = await api.getCompanySchedule(filters).catch(() => ({ ok: false, message: "Chưa tải được lịch dự án" } as const));

  const span = diffDays(filters.from, filters.to) + 1;
  const shift = (days: number) => {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (typeof value === "string" && value && key !== "from" && key !== "to") query.set(key, value);
    }
    query.set("from", addDays(filters.from, days));
    query.set("to", addDays(filters.to, days));
    return `/workload/schedule?${query}`;
  };
  const todayQuery = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (typeof value === "string" && value && key !== "from" && key !== "to") todayQuery.set(key, value);
  }

  return (
    <>
      <Suspense fallback={<div className="mt-4 h-9" />}>
        <WorkloadFilters teams={result.ok ? result.data.teams : []} />
      </Suspense>
      <div className="mt-3 flex items-center gap-1">
        <Link href={shift(-28)} prefetch={false} scroll={false} className="tf-icon-button" aria-label="Lùi 4 tuần">
          <ChevronLeft size={16} aria-hidden="true" />
        </Link>
        <Link href={`/workload/schedule${todayQuery.size ? `?${todayQuery}` : ""}`} prefetch={false} scroll={false} className="rounded-[8px] px-2.5 py-1.5 text-sm font-medium text-zinc-700 hover:bg-zinc-100">
          Hôm nay
        </Link>
        <Link href={shift(28)} prefetch={false} scroll={false} className="tf-icon-button" aria-label="Tới 4 tuần">
          <ChevronRight size={16} aria-hidden="true" />
        </Link>
        <span className="ml-2 text-xs text-zinc-500">{span} ngày</span>
      </div>
      {result.ok ? (
        <CompanySchedule data={result.data} />
      ) : (
        <div className="mt-6 rounded-[14px] border border-red-100 bg-red-50 px-5 py-4 text-sm text-red-700" role="alert">
          {result.message}
          <Link href="/workload/schedule" className="ml-3 font-semibold underline">Thử lại</Link>
        </div>
      )}
    </>
  );
}
