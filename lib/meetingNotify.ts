// Mỗi người chỉ có một mục hộp thư cho mỗi cuộc họp: sự kiện sau ghi đè mục cũ.
import type { PrismaClient } from "@prisma/client";
import { after } from "next/server";
import type { MeetingNotice } from "@/lib/meetingNotices";
import { prisma } from "@/lib/prisma";

export function meetingThreadKey(meetingId: string, userId: string): string {
  return `meeting-thread:${meetingId}:${userId}`;
}

/** Sự kiện cần người nhận chú ý: mục trở lại chưa đọc và lên đầu hộp thư */
export async function saveMeetingNotices(
  db: PrismaClient,
  meetingId: string,
  notices: MeetingNotice[],
  now = new Date()
): Promise<void> {
  // Mỗi upsert là một lệnh riêng, không transaction, nên hai lượt gọi không thể khoá chéo nhau.
  // Giữ where một khoá unique, trùng với create, không include: Prisma mới dùng ON CONFLICT.
  await Promise.all(
    notices.map(({ userId, type, message }) => {
      const dedupeKey = meetingThreadKey(meetingId, userId);
      const latest = { type, message, read: false, createdAt: now };
      return db.notification.upsert({
        where: { dedupeKey },
        create: { dedupeKey, userId, meetingId, ...latest },
        update: latest,
      });
    })
  );
}

/** Bảo đảm có mục để mở lại cuộc họp mà không báo gì; đã có mục thì giữ nguyên */
export async function ensureQuietMeetingItem(
  db: PrismaClient,
  meetingId: string,
  { userId, type, message }: MeetingNotice,
  now = new Date()
): Promise<void> {
  await db.notification.createMany({
    data: [{ dedupeKey: meetingThreadKey(meetingId, userId), userId, meetingId, type, message, read: true, createdAt: now }],
    skipDuplicates: true,
  });
}

/** Lưu mục họp rồi gửi push sau khi trả response */
export async function notifyMeeting(meetingId: string, notices: MeetingNotice[]): Promise<void> {
  if (notices.length === 0) return;
  await saveMeetingNotices(prisma, meetingId, notices);
  after(async () => {
    for (const { userId, type, message } of notices) {
      try {
        // Import muộn: webPush là "server-only", test chạy bằng node không nạp được.
        const { deliverPush } = await import("@/lib/webPush");
        await deliverPush([userId], { type, message, meetingId });
      } catch {
        console.warn("Web push delivery could not be completed.");
      }
    }
  });
}
