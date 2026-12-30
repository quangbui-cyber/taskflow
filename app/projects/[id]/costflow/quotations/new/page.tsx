import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { requireFeatureUser } from "@/lib/featureAccess";
import { loadPairedFinance } from "@/lib/costflow/pairedLoader";
import ModuleShell, { loadSidebarProjects } from "@/components/ModuleShell";
import CostFlowWorksheet from "@/components/CostFlowWorksheet";
import QuotationSourceChooser from "@/components/QuotationSourceChooser";
import { loadQuotationReuseCatalog } from "@/lib/costflow/quotationReuse";

export default async function QuotationPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ quotationId?: string; draftId?: string; start?: string }>;
}) {
  const [{ id }, { quotationId, draftId, start }, user] = await Promise.all([
    params,
    searchParams,
    requireFeatureUser("COSTFLOW"),
  ]);
  if (!draftId && (quotationId || start === "blank")) {
    redirect(`/projects/${id}/costflow/paired${quotationId ? `?quotationId=${encodeURIComponent(quotationId)}` : ""}`);
  }
  const choosingSource = !quotationId && !draftId && start !== "blank";
  const [loaded, sidebarProjects, catalogResult] = await Promise.all([
    loadPairedFinance(id, user, { quotationId, draftId, mode: "quote", headerOnly: choosingSource }),
    loadSidebarProjects(user.id),
    choosingSource
      ? loadQuotationReuseCatalog(id, user).then(items => ({ ok: true as const, items }), error => ({ ok: false as const, error }))
      : Promise.resolve({ ok: true as const, items: [] }),
  ]);
  if (!loaded) notFound();
  if (!catalogResult.ok) throw catalogResult.error;
  const { finance } = loaded;
  return <ModuleShell user={user} projectId={id} projects={sidebarProjects}>
    <div className="tf-module-page tf-costflow-page cfn-subroute">
      <nav className="tf-module-breadcrumb" aria-label="Đường dẫn">
        <Link href={`/projects/${id}/costflow?tab=scope`} className="cfn-back">← Tài chính dự án</Link>
        <span>·</span>
        <span>{finance.project.name}</span>
        <span>·</span>
        <span>Lập báo giá</span>
      </nav>
      {choosingSource
        ? <QuotationSourceChooser projectId={id} version={finance.version} items={catalogResult.items} />
        : <CostFlowWorksheet finance={finance} userId={user.id} mode="quote" quotationId={quotationId} draftId={draftId} />}
    </div>
  </ModuleShell>;
}
