import { requireFeatureUser } from "@/lib/featureAccess";
import { loadWorkflow } from "@/lib/workflow/service";
import { WorkflowPanel } from "@/components/WorkflowPanel";
import ModuleShell from "@/components/ModuleShell";

export default async function WorkflowPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const user = await requireFeatureUser("COSTFLOW");
  const { tab } = await searchParams;
  const data = await loadWorkflow(user);
  return <ModuleShell user={user} workflow><WorkflowPanel data={JSON.parse(JSON.stringify(data))} user={user} initialTab={tab} /></ModuleShell>;
}
