import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { uploadAccess } from "@/lib/driveUpload";
import { pushPendingFiles } from "@/lib/driveStorage";
import type { DossierStepKey } from "@/lib/dossiers";
import { prisma } from "@/lib/prisma";
import { readProjectUpload } from "@/lib/projectFiles";

export const runtime = "nodejs";

/** Tải tệp nhỏ của hồ sơ qua app (khi Google Drive chưa kết nối hoặc đang lỗi). */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Phiên đăng nhập đã hết hạn." }, { status: 401 });

  const { id: dossierId } = await params;
  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return Response.json({ error: "Không đọc được tệp gửi lên." }, { status: 400 });
  }
  const step = String(formData.get("step") ?? "") as DossierStepKey;
  if (!(await uploadAccess({ type: "dossier", dossierId, step }, user))) {
    return Response.json({ error: "Bạn không có quyền tải tệp lên đây." }, { status: 403 });
  }

  let upload: Awaited<ReturnType<typeof readProjectUpload>>;
  try {
    upload = await readProjectUpload(formData.get("file"), { allowXml: true });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Tệp không hợp lệ." }, { status: 400 });
  }
  if (!upload) return Response.json({ error: "Vui lòng chọn một tài liệu." }, { status: 400 });

  const file = await prisma.dossierFile.create({
    data: { dossierId, step, uploaderId: user.id, ...upload },
    select: { id: true, name: true },
  });
  after(() => pushPendingFiles());
  revalidatePath(`/dossiers/${dossierId}`);
  return Response.json({ file });
}
