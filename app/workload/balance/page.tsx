import { notFound } from "next/navigation";
import BalanceProjects from "@/components/workload/BalanceProjects";
import { requireFeatureUser } from "@/lib/featureAccess";
import { workloadPlanningEnabled } from "@/lib/features";
import { prisma } from "@/lib/prisma";
import { queryBalanceProjects } from "@/lib/workload/balance";

export default async function BalancePage({
  searchParams,
}: { searchParams: Promise<{ month?: string; team?: string; q?: string; forecast?: string }> }) {
  if (!workloadPlanningEnabled()) notFound();
  const user = await requireFeatureUser("WORKLOAD");
  const params = await searchParams;
  const result = await queryBalanceProjects(prisma, user, {
    month: typeof params.month === "string" ? params.month : "",
    asOf: new Date(),
    team: typeof params.team === "string" ? params.team : undefined,
    q: typeof params.q === "string" ? params.q : undefined,
    includeForecast: params.forecast === "1",
  }).catch(() => ({ ok: false as const, message: "Chưa tải được dữ liệu cân tải." }));
  return result.ok
    ? <BalanceProjects data={result.value} filters={params} />
    : <p className="mt-5 rounded-[14px] border border-red-200 px-4 py-3 text-sm text-red-700" role="alert">{result.message}</p>;
}
