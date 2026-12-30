import Link from "next/link";
import { notFound } from "next/navigation";
import { requireFeatureUser } from "@/lib/featureAccess";
import { loadPairedFinance } from "@/lib/costflow/pairedLoader";
import ModuleShell, { loadSidebarProjects } from "@/components/ModuleShell";
import CostFlowWorksheet from "@/components/CostFlowWorksheet";

export default async function IcFromQuotationPage({ params, searchParams }: {
  params: Promise<{ id: string; quotationId: string }>;
  searchParams: Promise<{ draftId?: string; revisionId?: string }>;
}) {
  const [{ id, quotationId }, { draftId, revisionId }, user] = await Promise.all([
    params,
    searchParams,
    requireFeatureUser("COSTFLOW"),
  ]);
  const [loaded, sidebarProjects] = await Promise.all([
    loadPairedFinance(id, user, { quotationId, draftId, revisionId, mode: "ic" }),
    loadSidebarProjects(user.id),
  ]);
  if (!loaded) notFound();
  const { finance } = loaded;
  return <ModuleShell user={user} projectId={id} projects={sidebarProjects}>
    <div className="tf-module-page tf-costflow-page">
      <nav className="tf-module-breadcrumb" aria-label="Đường dẫn">
        <Link href={`/projects/${id}`}>{finance.project.name}</Link><span>›</span>
        <Link href={`/projects/${id}/costflow`}>CostFlow</Link><span>›</span><span>IC từ báo giá</span>
      </nav>
      <CostFlowWorksheet finance={finance} userId={user.id} mode="ic" quotationId={quotationId} draftId={draftId} revisionId={revisionId} />
    </div>
  </ModuleShell>;
}
