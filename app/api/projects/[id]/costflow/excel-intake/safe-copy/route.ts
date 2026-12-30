import { getFeatureUser } from "@/lib/featureAccess";
import { attachmentDisposition } from "@/lib/contentDisposition";
import { createSafeExcelImportCopy } from "@/lib/costflow/excelSafeImport";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await getFeatureUser("COSTFLOW");
  if (!actor) return new Response("Unauthorized", { status: 401 });
  const { id } = await params;
  const roleAllowed = actor.role === "ADMIN" || actor.role === "ACCOUNT";
  const [project, membership] = await Promise.all([
    prisma.project.findUnique({ where: { id }, select: { id: true } }),
    actor.role === "ADMIN"
      ? Promise.resolve({ userId: actor.id })
      : prisma.projectMember.findUnique({ where: { projectId_userId: { projectId: id, userId: actor.id } }, select: { userId: true } }),
  ]);
  if (!roleAllowed || !project || !membership) return new Response("Not found", { status: 404 });

  try {
    const form = await request.formData();
    if (form.get("confirmed") !== "true") return Response.json({ error: "Cần xác nhận rõ ràng trước khi tạo bản nhập an toàn." }, { status: 422 });
    const upload = form.get("file");
    if (!(upload instanceof File) || upload.size === 0) return Response.json({ error: "Chưa chọn file XLSX." }, { status: 422 });
    const result = await createSafeExcelImportCopy(
      new Uint8Array(await upload.arrayBuffer()),
      { sheet: String(form.get("sheet") ?? "").trim() || undefined, range: String(form.get("range") ?? "").trim() || undefined },
      { filename: upload.name, mimeType: upload.type },
    );
    return new Response(new Uint8Array(result.bytes), { headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": attachmentDisposition(result.filename),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "X-TaskFlow-Original-SHA256": result.originalSha256,
      "X-TaskFlow-Transformed-SHA256": result.transformedSha256,
      "X-TaskFlow-Replaced-Formula-Count": String(result.replacements.length),
    } });
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 240) : "Không thể tạo bản nhập an toàn.";
    return Response.json({ error: message }, { status: 422, headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
  }
}
