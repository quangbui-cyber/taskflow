import type { PrismaClient } from "@prisma/client";
import { meetingRecapsEnabled } from "@/lib/features";
import { saveMeetingNotices } from "@/lib/meetingNotify";
import { prisma } from "@/lib/prisma";
import { MEETING_START_PROMPT_WINDOW_MS, meetingStartPromptMessage } from "@/lib/meetingStartPromptText";

/** Giành quyền nhắc rồi lưu vào mục họp; false nếu lượt cron khác đã nhắc. */
async function savePrompt(db: PrismaClient, meetingId: string, userId: string, message: string, now: Date) {
  const claimed = await db.meeting.updateMany({
    where: { id: meetingId, startPromptedAt: null },
    data: { startPromptedAt: now },
  });
  if (claimed.count === 0) return false;
  try {
    await saveMeetingNotices(db, meetingId, [{ userId, type: "MEETING_RECAP_PROMPT", message }], now);
  } catch (error) {
    // Trả lại quyền để lượt cron sau thử lại.
    await db.meeting.updateMany({ where: { id: meetingId }, data: { startPromptedAt: null } });
    throw error;
  }
  return true;
}

/**
 * Báo người ghi biên bản (mặc định là người tổ chức) khi cuộc họp vừa bắt đầu mà chưa có biên bản: bấm vào là mở trang
 * biên bản và ghi âm ngay. Mỗi cuộc họp chỉ báo một lần (startPromptedAt).
 */
export async function sendMeetingStartPrompts(now = new Date(), db: PrismaClient = prisma) {
  if (!meetingRecapsEnabled()) return { prompted: 0 };

  const meetings = await db.meeting.findMany({
    where: {
      status: "SCHEDULED",
      startAt: { lte: now, gte: new Date(now.getTime() - MEETING_START_PROMPT_WINDOW_MS) },
      endAt: { gt: now },
      startPromptedAt: null,
      recap: null,
    },
    select: {
      id: true,
      title: true,
      organizer: { select: { id: true, isActive: true } },
      recorder: { select: { id: true, isActive: true } },
    },
  });
  // Người ghi biên bản đã nghỉ thì báo người tổ chức; cả hai đều nghỉ thì bỏ qua.
  const targets = meetings.flatMap((meeting) => {
    const userId = [meeting.recorder, meeting.organizer].find((person) => person?.isActive)?.id;
    return userId ? [{ ...meeting, userId }] : [];
  });

  const results = await Promise.allSettled(
    targets.map(async ({ id: meetingId, title, userId }) => {
      const message = meetingStartPromptMessage(title);
      if (!(await savePrompt(db, meetingId, userId, message, now))) return false;
      try {
        // Import muộn: webPush là "server-only", test chạy bằng node không nạp được.
        const { deliverPush } = await import("@/lib/webPush");
        await deliverPush([userId], { type: "MEETING_RECAP_PROMPT", message, meetingId });
      } catch {
        console.warn("A meeting start push notification could not be sent.");
      }
      return true;
    })
  );
  for (const result of results) {
    if (result.status === "rejected") console.error("A meeting start prompt could not be saved.", result.reason);
  }
  return { prompted: results.filter((result) => result.status === "fulfilled" && result.value).length };
}

/**
 * Giờ bắt đầu của cuộc họp kế tiếp cần nhắc, để cron ngủ đến lúc đó. Họp vừa bắt đầu mà chưa nhắc được
 * cho ra giờ đã qua, nên cron chạy lại ngay phút sau.
 */
export async function nextMeetingStartPromptAt(now = new Date(), db: PrismaClient = prisma): Promise<Date | null> {
  if (!meetingRecapsEnabled()) return null;
  const next = await db.meeting.findFirst({
    where: {
      status: "SCHEDULED",
      startAt: { gte: new Date(now.getTime() - MEETING_START_PROMPT_WINDOW_MS) },
      endAt: { gt: now },
      startPromptedAt: null,
      recap: null,
    },
    orderBy: { startAt: "asc" },
    select: { startAt: true },
  });
  return next?.startAt ?? null;
}
