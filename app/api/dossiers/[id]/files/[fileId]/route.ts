import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { canViewDossiers } from "@/lib/dossiers";
import { trashDriveFileSafe } from "@/lib/driveStorage";
import { prisma } from "@/lib/prisma";
import { openStoredFileResponse } from "@/lib/storedFileResponse";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string; fileId: string }> };

async function findFile(context: Context) {
  const user = await getCurrentUser();
  if (!user) return { error: Response.json({ error: "Phiên đăng nhập đã hết hạn." }, { status: 401 }) };
  if (!canViewDossiers(user.role)) {
    return { error: Response.json({ error: "Bạn không có quyền xem hồ sơ này." }, { status: 403 }) };
  }
  const { id, fileId } = await context.params;
  const file = await prisma.dossierFile.findFirst({ where: { id: fileId, dossierId: id } });
  if (!file) return { error: Response.json({ error: "Không tìm thấy tệp." }, { status: 404 }) };
  return { user, file };
}

export async function GET(_request: Request, context: Context) {
  const found = await findFile(context);
  if (found.error) return found.error;
  if (found.file.url) return Response.redirect(found.file.url, 302);
  return openStoredFileResponse(found.file, found.user.email);
}

export async function DELETE(_request: Request, context: Context) {
  const found = await findFile(context);
  if (found.error) return found.error;
  const { id, dossierId, driveFileId } = found.file;
  await prisma.dossierFile.delete({ where: { id } });
  if (driveFileId) after(() => trashDriveFileSafe(driveFileId));
  revalidatePath(`/dossiers/${dossierId}`);
  return Response.json({ success: true });
}
