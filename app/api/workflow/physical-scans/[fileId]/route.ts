import { getFeatureUser } from "@/lib/featureAccess";
import { attachmentDisposition } from "@/lib/contentDisposition";
import { prisma } from "@/lib/prisma";
import { loadDocument } from "@/lib/workflow/service";

export const runtime = "nodejs";

export async function GET(_request: Request, { params }: { params: Promise<{ fileId: string }> }) {
  const user = await getFeatureUser("COSTFLOW");
  if (!user) return new Response("Not found", { status: 404 });
  const { fileId } = await params;
  const file = await prisma.workflowPhysicalScanFile.findUnique({
    where: { id: fileId },
    include: { batch: { select: { requestId: true } } },
  });
  if (!file || !(await loadDocument(file.batch.requestId, user))) {
    return new Response("Not found", { status: 404 });
  }
  return new Response(new Uint8Array(file.data), {
    headers: {
      "Content-Type": file.mimeType || "application/octet-stream",
      "Content-Disposition": attachmentDisposition(file.name),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
