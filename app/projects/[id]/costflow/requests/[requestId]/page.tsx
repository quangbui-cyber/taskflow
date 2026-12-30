import Link from "next/link";
import { notFound } from "next/navigation";
import { requireFeatureUser } from "@/lib/featureAccess";
import { loadFinance } from "@/lib/costflow/service";
import ModuleShell from "@/components/ModuleShell";
import { FullDossierReview } from "@/components/costflow/review/FullDossierReview";

export default async function DossierReviewPage({ params }: { params: Promise<{ id: string; requestId: string }> }) {
  const { id, requestId } = await params;
  const user = await requireFeatureUser("COSTFLOW");
  const finance = await loadFinance(id, user);
  if (!finance || !finance.requests.some(request => request.id === requestId)) notFound();
  return <ModuleShell user={user} projectId={id}><div className="tf-module-page tf-costflow-page">
    <Link className="tf-link" href={`/projects/${id}/costflow?tab=requests#request-${requestId}`}>Quay lại Hồ sơ & Trình duyệt</Link>
    <FullDossierReview finance={JSON.parse(JSON.stringify(finance))} requestId={requestId} user={{ id: user.id, role: user.role }} />
  </div></ModuleShell>;
}
