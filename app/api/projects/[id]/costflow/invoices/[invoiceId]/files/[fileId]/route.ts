import { getFeatureUser } from "@/lib/featureAccess";
import { attachmentDisposition, inlineDisposition } from "@/lib/contentDisposition";
import { hasProjectFullEvidenceAccess, isAssignedToWorkflowRequest } from "@/lib/costflow/evidenceAccess";
import { previewMime } from "@/lib/costflow/icEvidence";
import { prisma } from "@/lib/prisma";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string; invoiceId: string; fileId: string }> },
) {
  const user = await getFeatureUser("COSTFLOW");
  if (!user) return new Response("Not found", { status: 404 });

  const { id: projectId, invoiceId, fileId } = await params;

  const [member, dd, workspace, file] = await Promise.all([
    prisma.projectMember.findUnique({
      where: { projectId_userId: { projectId, userId: user.id } },
      select: { userId: true },
    }),
    prisma.workflowRoleGrant.findFirst({
      where: { userId: user.id, role: "AC_DD", revokedAt: null },
      select: { id: true },
    }),
    prisma.costFlowWorkspace.findUnique({
      where: { projectId },
      select: { data: true },
    }),
    prisma.vendorInvoiceFile.findFirst({
      where: { id: fileId, invoiceId, invoice: { projectId } },
      select: {
        id: true,
        format: true,
        name: true,
        mimeType: true,
        data: true,
      },
    }),
  ]);

  if (!file) return new Response("Not found", { status: 404 });

  let authorized = hasProjectFullEvidenceAccess({
    actorId: user.id,
    role: user.role,
    isMember: !!member,
    isDd: !!dd,
    workspaceData: workspace?.data,
  });

  if (!authorized) {
    const applications = await prisma.vendorInvoiceApplication.findMany({
      where: { invoiceId, projectId },
      select: { requestId: true },
    });
    const requestIds = [...new Set(applications.map(app => app.requestId))];
    if (requestIds.length > 0) {
      const linkedRequests = await prisma.workflowRequest.findMany({
        where: { id: { in: requestIds }, projectId, module: "COSTFLOW" },
        select: {
          id: true,
          creatorId: true,
          cashAssigneeId: true,
          steps: true,
          readers: { where: { userId: user.id }, select: { id: true }, take: 1 },
        },
      });
      authorized = linkedRequests.some(req =>
        isAssignedToWorkflowRequest(
          {
            id: req.id,
            creatorId: req.creatorId,
            cashAssigneeId: req.cashAssigneeId,
            steps: req.steps,
            hasReaderGrant: req.readers.length > 0,
          },
          user.id,
        ),
      );
    }
  }

  if (!authorized) return new Response("Not found", { status: 404 });

  const url = new URL(request.url);
  const wantsPreview = url.searchParams.get("preview") === "1";

  if (wantsPreview) {
    if (file.format !== "PDF") {
      return new Response("Chỉ hỗ trợ xem trực tiếp bản thể hiện PDF của hóa đơn VAT.", { status: 415 });
    }
    const safeMime = previewMime(file.mimeType, file.data);
    if (safeMime !== "application/pdf") {
      return new Response("Định dạng PDF không hợp lệ để xem trực tiếp.", { status: 415 });
    }
    return new Response(new Uint8Array(file.data), {
      headers: {
        "Content-Type": safeMime,
        "Content-Disposition": inlineDisposition(file.name),
        "Content-Security-Policy": "sandbox; frame-ancestors 'self'; default-src 'none';",
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "SAMEORIGIN",
        "Cache-Control": "private, no-store",
      },
    });
  }

  const downloadContentType = file.format === "XML" ? "application/xml" : (file.mimeType || "application/octet-stream");
  return new Response(new Uint8Array(file.data), {
    headers: {
      "Content-Type": downloadContentType,
      "Content-Disposition": attachmentDisposition(file.name),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
}
