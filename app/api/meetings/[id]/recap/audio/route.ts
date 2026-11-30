import { getCurrentUser } from "@/lib/auth";
import { canManageMeetingRecap } from "@/lib/meetingRecap";
import { findRecapMeeting } from "@/lib/meetingRecapData";
import { openRecapAudio } from "@/lib/meetingRecapJob";

export const runtime = "nodejs";
export const maxDuration = 300;

/** Tải file ghi âm còn giữ lại sau lần chép lời lỗi (chỉ người quản lý biên bản). */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Phiên đăng nhập đã hết hạn." }, { status: 401 });
  const { id } = await params;
  const meeting = await findRecapMeeting(id);
  if (!meeting || !canManageMeetingRecap(meeting, user)) {
    return Response.json({ error: "Bạn không có quyền tải file ghi âm này." }, { status: 403 });
  }
  const pathname = meeting.recap?.audioPathname;
  const audio = pathname ? await openRecapAudio(pathname).catch(() => null) : null;
  if (!pathname || !audio) return Response.json({ error: "File ghi âm không còn." }, { status: 404 });

  const fallback = pathname.slice(pathname.lastIndexOf("/") + 1);
  const name = encodeURIComponent(meeting.recap?.audioName || fallback).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);
  return new Response(audio.stream, {
    headers: {
      "Content-Type": audio.blob.contentType,
      "Content-Length": String(audio.blob.size),
      "Content-Disposition": `attachment; filename="${fallback}"; filename*=UTF-8''${name}`,
      "Cache-Control": "private, no-store",
    },
  });
}
