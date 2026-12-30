import { getFeatureUser } from "@/lib/featureAccess";
import { attachmentDisposition } from "@/lib/contentDisposition";
import { extractWorkspaceAccountantId, isAssignedToWorkflowRequest } from "@/lib/costflow/evidenceAccess";
import { prisma } from "@/lib/prisma";

function payloadReferencesSupplier(payload: unknown, supplierId: string): boolean {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  const record = payload as Record<string, unknown>;
  if (!Array.isArray(record.vendorSnapshots)) return false;
  return record.vendorSnapshots.some(
    item => !!item && typeof item === "object" && (item as Record<string, unknown>).supplierId === supplierId,
  );
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ supplierId: string; evidenceId: string }> },
) {
  const user = await getFeatureUser("COSTFLOW");
  if (!user) return new Response("Not found", { status: 404 });

  const { supplierId, evidenceId } = await params;

  const evidence = await prisma.supplierEvidence.findFirst({
    where: { id: evidenceId, supplierId },
    select: { id: true, name: true, mimeType: true, data: true },
  });
  if (!evidence) return new Response("Not found", { status: 404 });

  let authorized = user.role === "ADMIN" || user.role === "ACCOUNT";

  if (!authorized) {
    const ddGrant = await prisma.workflowRoleGrant.findFirst({
      where: { userId: user.id, role: "AC_DD", revokedAt: null },
      select: { id: true },
    });
    if (ddGrant) authorized = true;
  }

  if (!authorized) {
    const workspaces = await prisma.costFlowWorkspace.findMany({
      select: { data: true },
    });
    if (workspaces.some(ws => extractWorkspaceAccountantId(ws.data) === user.id)) {
      authorized = true;
    }
  }

  if (!authorized) {
    const supplierPrefix = `SUPPLIER:${supplierId}:`;
    const candidateRequests = await prisma.workflowRequest.findMany({
      where: {
        module: "COSTFLOW",
        OR: [
          { paymentRecipients: { some: { recipientKey: { startsWith: supplierPrefix } } } },
          { creatorId: user.id },
          { cashAssigneeId: user.id },
          { readers: { some: { userId: user.id } } },
        ],
      },
      select: {
        id: true,
        creatorId: true,
        cashAssigneeId: true,
        steps: true,
        payload: true,
        readers: { where: { userId: user.id }, select: { id: true }, take: 1 },
        paymentRecipients: {
          where: { recipientKey: { startsWith: supplierPrefix } },
          select: { id: true },
          take: 1,
        },
      },
    });

    authorized = candidateRequests.some(
      req =>
        (req.paymentRecipients.length > 0 || payloadReferencesSupplier(req.payload, supplierId))
        && isAssignedToWorkflowRequest(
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

  if (!authorized) return new Response("Not found", { status: 404 });

  return new Response(new Uint8Array(evidence.data), {
    headers: {
      "Content-Type": evidence.mimeType || "application/octet-stream",
      "Content-Disposition": attachmentDisposition(evidence.name),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
}
