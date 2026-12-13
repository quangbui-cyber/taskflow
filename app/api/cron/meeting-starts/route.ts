import { readWake, sleepUntil } from "@/lib/cronWake";
import { nextMeetingStartPromptAt, sendMeetingStartPrompts } from "@/lib/meetingStartPrompts";

export const runtime = "nodejs";

/** Vercel Cron gọi mỗi phút (cần gói Pro). Báo người tổ chức khi cuộc họp bắt đầu. */
export async function GET(request: Request) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret || request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  // Chưa đến giờ cuộc họp nào thì không chạm database, để Neon được tắt.
  const wake = await readWake("meeting-starts");
  if (!wake.due) return Response.json({ ok: true, skipped: true });
  try {
    const now = new Date();
    const result = await sendMeetingStartPrompts(now);
    await sleepUntil("meeting-starts", await nextMeetingStartPromptAt(now), wake.seen, now);
    return Response.json({ ok: true, ...result });
  } catch (error) {
    console.error("Meeting start prompts failed", error);
    return Response.json({ ok: false }, { status: 503 });
  }
}
