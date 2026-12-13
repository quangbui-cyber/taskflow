import { getCurrentUser } from "@/lib/auth";
import { retryMeetingRecapTranscription } from "@/lib/meetingRecapWorkflow";

export const runtime = "nodejs";
export const maxDuration = 300;

/** Chép lời lại từ file ghi âm đã giữ sau lần lỗi. */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Phiên đăng nhập đã hết hạn." }, { status: 401 });
  const { id } = await params;
  const result = await retryMeetingRecapTranscription(id, user);
  if (!result.success) return Response.json({ error: result.error }, { status: result.status });
  return Response.json({ ok: true });
}
