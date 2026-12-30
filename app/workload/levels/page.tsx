import { notFound } from "next/navigation";
import { requireFeatureUser } from "@/lib/featureAccess";
import { workloadPlanningEnabled } from "@/lib/features";
import { prisma } from "@/lib/prisma";
import { queryLevelDemand } from "@/lib/workload/levels";
import { isISODate, todayVN } from "@/lib/workload/timelineDates";
import LevelsGrid from "@/components/workload/LevelsGrid";

export default async function LevelsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!workloadPlanningEnabled()) notFound();
  const user = await requireFeatureUser("WORKLOAD");
  const params = await searchParams;
  const month = typeof params.month === "string" && isISODate(params.month + "-01") ? params.month : todayVN().slice(0, 7);
  const monthTo = typeof params.monthTo === "string" && isISODate(params.monthTo + "-01") ? params.monthTo : month;
  const team = typeof params.team === "string" ? params.team : undefined;
  const includeForecast = params.forecast === "1";
  const result = await queryLevelDemand(prisma, user, { monthFrom: month, monthTo, team, includeForecast })
    .catch(() => ({ ok: false as const, message: "Chưa tải được nhu cầu theo cấp." }));
  return result.ok ? <LevelsGrid data={result.value} month={month} monthTo={monthTo} team={team ?? ""} forecast={includeForecast} />
    : <p role="alert" className="mt-6 text-sm text-red-700">{result.message}</p>;
}
