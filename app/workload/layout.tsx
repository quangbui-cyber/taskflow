import { Suspense } from "react";
import { notFound } from "next/navigation";
import { requireFeatureUser } from "@/lib/featureAccess";
import { workloadEnabled, workloadPlanningEnabled } from "@/lib/features";
import Sidebar from "@/components/Sidebar";
import HubTabs from "@/components/HubTabs";
import WorkloadTabs from "@/components/workload/WorkloadTabs";

export default async function WorkloadLayout({ children }: { children: React.ReactNode }) {
  if (!workloadEnabled()) notFound();
  const user = await requireFeatureUser("WORKLOAD");
  return (
    <div className="tf-shell">
      <Sidebar user={user} activeSection="workload" />
      <main className="tf-main bg-zinc-50">
        <HubTabs section="workload" role={user.role} />
        <div className="mx-auto w-full max-w-[1320px] px-4 pb-10 pt-6 sm:px-8 lg:px-10">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <h1 className="tf-page-title">Điều phối</h1>
          </div>
          <Suspense fallback={<div className="mt-4 h-10" />}>
            <WorkloadTabs planning={workloadPlanningEnabled()} />
          </Suspense>
          {children}
        </div>
      </main>
    </div>
  );
}
