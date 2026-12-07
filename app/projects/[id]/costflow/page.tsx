import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { loadFinance } from "@/lib/costflow/service";
import CostFlowWorkspace from "@/components/costflow-next/CostFlowWorkspace";
import ModuleShell from "@/components/ModuleShell";

export default async function CostFlowPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string; sub?: string }>;
}) {
  const { id } = await params;
  const { tab, sub } = await searchParams;
  const user = await requireUser();
  const finance = await loadFinance(id, user);
  if (!finance) notFound();
  return (
    <ModuleShell user={user} projectId={id}>
      <CostFlowWorkspace
        initialTab={tab}
        initialSubTab={sub}
        user={user}
        finance={JSON.parse(JSON.stringify(finance))}
      />
    </ModuleShell>
  );
}
