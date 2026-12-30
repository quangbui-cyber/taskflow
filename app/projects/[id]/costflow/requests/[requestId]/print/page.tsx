import { notFound } from "next/navigation";
import { requireFeatureUser } from "@/lib/featureAccess";
import { getCostFlowPrintDocument } from "@/lib/costflow/exportData";
import { WorkflowPrintView } from "@/components/WorkflowPrintView";
import Link from "next/link";
import { ApprovedPrintUnavailableError } from "@/lib/workflow/printDocument";
import { Alert, Panel } from "@/components/ui/Presentation";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function PrintCostFlowRequest({
  params,
}: {
  params: Promise<{ id: string; requestId: string }>;
}) {
  const { id, requestId } = await params;
  const user = await requireFeatureUser("COSTFLOW");
  let printDoc;
  try { printDoc = await getCostFlowPrintDocument(id, requestId, user); }
  catch (error) {
    if (!(error instanceof ApprovedPrintUnavailableError)) throw error;
    return <main className="mx-auto max-w-3xl space-y-4 p-6"><h1 className="text-xl font-semibold">Chưa thể phát hành bản in</h1><Panel><Alert tone="warning" title={error.message}>{error.reason === "ATTESTATION" ? "Người quản trị cần kiểm tra cấu hình khóa phát hành gốc. Hồ sơ, chữ ký và mã băm cũ được giữ nguyên." : "Cần đối soát nguồn bản duyệt trước khi in. Không tạo lại bản ký từ dữ liệu hiện tại."}</Alert></Panel><Link className="tf-link" href={`/projects/${id}/costflow?tab=approvals#request-${requestId}`}>Về hồ sơ</Link></main>;
  }
  if (!printDoc) notFound();

  return (
    <WorkflowPrintView
      doc={printDoc}
      backHref={`/projects/${id}/costflow?tab=approvals#request-${requestId}`}
    />
  );
}
