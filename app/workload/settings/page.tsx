import { notFound } from "next/navigation";
import SettingsEditor from "@/components/workload/SettingsEditor";
import { requireFeatureUser } from "@/lib/featureAccess";
import { workloadPlanningEnabled } from "@/lib/features";
import { prisma } from "@/lib/prisma";
import { queryWorkloadSettings } from "@/lib/workload/settings";

export default async function WorkloadSettingsPage() {
  if (!workloadPlanningEnabled()) notFound();
  const result = await queryWorkloadSettings(prisma, await requireFeatureUser("WORKLOAD"));
  return result.ok ? <SettingsEditor data={result.value} /> : <p className="mt-5 text-sm text-red-700" role="alert">{result.message}</p>;
}
