// Mỗi người chỉ có một mục hộp thư cho mỗi cuộc họp: sự kiện sau ghi đè mục cũ.
import type { PrismaClient } from "@prisma/client";
import { after } from "next/server";
import type { MeetingNotice } from "@/lib/meetingNotices";
import { prisma } from "@/lib/prisma";

export function meetingThreadKey(meetingId: string, userId: string): string {
  return `meeting-thread:${meetingId}:${userId}`;
}

/** Mỗi người một thông báo, mục khai báo trước được giữ như onePerPerson trong meetingNotices */
function onePerUser(notices: MeetingNotice[]): MeetingNotice[] {
  const byUser = new Map<string, MeetingNotice>();
  for (const notice of notices) {
    if (!byUser.has(notice.userId)) byUser.set(notice.userId, notice);
  }
  return [...byUser.values()];
}

/** Người cùng nhận một câu đi chung một lượt push */
export function groupPushes(notices: MeetingNotice[]) {
  const groups = new Map<string, { userIds: string[]; type: MeetingNotice["type"]; message: string }>();
  for (const { userId, type, message } of onePerUser(notices)) {
    const key = JSON.stringify([type, message]);
    const group = groups.get(key);
    if (group) group.userIds.push(userId);
    else groups.set(key, { userIds: [userId], type, message });
  }
  return [...groups.values()];
}

/** Thao tác chính đã lưu xong: lỗi ghi thông báo chỉ cảnh báo, không kèm nội dung hay tên người */
export async function saveQuietly(save: () => Promise<void>): Promise<void> {
  try {
    await save();
  } catch {
    console.warn("A meeting notification could not be saved.");
  }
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
    onePerUser(notices).map(({ userId, type, message }) => {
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

/** Huỷ cả chuỗi chỉ báo ở một buổi: mục của các buổi huỷ còn lại thành đã đọc */
export async function readCancelledSessions(db: PrismaClient, meetingIds: string[], userIds: string[]): Promise<void> {
  await db.notification.updateMany({
    where: { meetingId: { in: meetingIds }, userId: { in: userIds }, read: false },
    data: { read: true },
  });
}

/** Người dự trả lời: cập nhật mục của người tổ chức và trả về các thông báo cần push, kể cả khi không lưu được */
export async function saveMeetingResponse(
  db: PrismaClient,
  meeting: { id: string; title: string; organizerId: string },
  responder: { id: string; name: string },
  response: "ACCEPTED" | "DECLINED"
): Promise<MeetingNotice[]> {
  if (responder.id === meeting.organizerId) return [];
  const notice = (verb: string): MeetingNotice => ({
    userId: meeting.organizerId,
    type: "MEETING_RESPONSE",
    message: `${responder.name} ${verb} tham dự cuộc họp “${meeting.title}”`,
  });
  const declined = notice("từ chối");
  if (response === "DECLINED") {
    await saveQuietly(() => saveMeetingNotices(db, meeting.id, [declined]));
    return [declined];
  }
  // Nhận lời chỉ hiện trong số đếm; từ chối mới cần người tổ chức chú ý.
  const accepted = notice("sẽ");
  await saveQuietly(async () => {
    await ensureQuietMeetingItem(db, meeting.id, accepted);
    // Còn người khác từ chối thì mục giữ trạng thái chưa đọc, vì câu của họ có thể đã bị câu này ghi đè.
    const othersDeclined = await db.meetingAttendee.count({
      where: { meetingId: meeting.id, response: "DECLINED", userId: { not: responder.id } },
    });
    // Đổi ý: sửa câu từ chối của chính người này; mục đã bị sự kiện khác ghi đè thì giữ nguyên.
    await db.notification.updateMany({
      where: {
        dedupeKey: meetingThreadKey(meeting.id, meeting.organizerId),
        type: declined.type,
        message: declined.message,
      },
      data: { message: accepted.message, ...(othersDeclined === 0 && { read: true }) },
    });
  });
  return [];
}

/** Lưu mục họp rồi gửi push sau khi trả response; lưu lỗi vẫn gửi push */
export async function notifyMeeting(
  meetingId: string,
  notices: MeetingNotice[],
  db: PrismaClient = prisma,
  push: typeof pushMeetingNotices = pushMeetingNotices
): Promise<void> {
  await saveQuietly(() => saveMeetingNotices(db, meetingId, notices));
  push(meetingId, notices);
}

/** Gửi push cho các thông báo, sau khi trả response */
export function pushMeetingNotices(meetingId: string, notices: MeetingNotice[]): void {
  if (notices.length === 0) return;
  after(async () => {
    await Promise.allSettled(
      groupPushes(notices).map(async ({ userIds, type, message }) => {
        try {
          // Import muộn: webPush là "server-only", test chạy bằng node không nạp được.
          const { deliverPush } = await import("@/lib/webPush");
          await deliverPush(userIds, { type, message, meetingId });
        } catch {
          console.warn("Web push delivery could not be completed.");
        }
      })
    );
  });
}
