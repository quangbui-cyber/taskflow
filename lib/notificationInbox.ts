// Đếm chưa đọc và dữ liệu khối Lịch họp: mỗi cuộc họp là một mục, dù còn nhiều dòng cũ.
import type { Prisma, PrismaClient } from "@prisma/client";
import { formatHour } from "@/lib/dates";
import { formatMeetingWhen, vnDayRange } from "@/lib/meetings";

export const INBOX_DAYS = 7;
const ARCHIVE_DAYS = 30;
export const MEETING_PREFIX = "MEETING_";

export type MeetingInboxItem = {
  notificationId: string;
  meetingId: string | null;
  type: string;
  message: string;
  read: boolean;
  createdAt: Date;
  live: null | {
    title: string;
    startAt: Date;
    endAt: Date;
    roomName: string | null;
    cancelled: boolean;
    isOrganizer: boolean;
    myResponse: string | null; // null khi không phải người dự
    accepted: number;
    declined: number;
    pending: number;
  };
};

const daysBefore = (now: Date, days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000);

/** Câu nhắc họp gộp cả ngày, giờ Việt Nam. */
export function dailyMeetingReminder(meetings: { title: string; startAt: Date }[]): string {
  const sorted = [...meetings].sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
  if (sorted.length === 1) return `Hôm nay bạn có họp “${sorted[0].title}” lúc ${formatHour(sorted[0].startAt)}.`;
  const list = sorted.map((meeting) => `${formatHour(meeting.startAt)} ${meeting.title}`).join(", ");
  return `Hôm nay bạn có ${sorted.length} cuộc họp: ${list}.`;
}

type ReminderMeeting = { title: string; startAt: Date; organizerId: string; attendees: { userId: string }[] };

/** Mỗi người một thông báo cho cả ngày, không phải mỗi cuộc họp một thông báo. */
export function dailyMeetingReminderRows(meetings: ReminderMeeting[], dateKey: string): Prisma.NotificationCreateManyInput[] {
  const meetingsByUser = new Map<string, ReminderMeeting[]>();
  for (const meeting of meetings) {
    const userIds = new Set([meeting.organizerId, ...meeting.attendees.map((attendee) => attendee.userId)]);
    for (const userId of userIds) {
      const own = meetingsByUser.get(userId);
      if (own) own.push(meeting);
      else meetingsByUser.set(userId, [meeting]);
    }
  }
  return [...meetingsByUser].map(([userId, own]) => ({
    dedupeKey: `meetings:${dateKey}:${userId}`,
    userId,
    type: "MEETING_REMINDER",
    message: dailyMeetingReminder(own),
  }));
}

/** Mục của họp đã kết thúc hoặc đã hủy quá một ngày tự đọc, trừ biên bản. Nhắc họp gộp thì sang ngày mới là đọc. */
export async function autoReadPastMeetings(db: PrismaClient, now = new Date()): Promise<number> {
  const dayAgo = daysBefore(now, 1);
  const { count } = await db.notification.updateMany({
    where: {
      read: false,
      OR: [
        {
          type: { startsWith: MEETING_PREFIX, notIn: ["MEETING_RECAP_READY", "MEETING_RECAP_FAILED", "MEETING_RECAP_SHARED"] },
          createdAt: { lt: dayAgo },
          meeting: { OR: [{ endAt: { lt: dayAgo } }, { cancelledAt: { lt: dayAgo } }] },
        },
        { type: "MEETING_REMINDER", meetingId: null, createdAt: { lt: vnDayRange(now).start } },
      ],
    },
    data: { read: true },
  });
  return count;
}

/** Mục công việc đếm theo dòng, họp đếm theo cuộc. Chạy ở mọi trang nên chỉ đếm, không tải dòng. */
export async function countUnread(db: PrismaClient, userId: string, now = new Date()): Promise<number> {
  const unread = { userId, read: false, createdAt: { gte: daysBefore(now, INBOX_DAYS) } };
  const meetingType = { startsWith: MEETING_PREFIX };
  const [others, meetings] = await Promise.all([
    db.notification.count({ where: { ...unread, NOT: { type: meetingType } } }),
    db.notification.groupBy({ by: ["meetingId"], where: { ...unread, type: meetingType }, _count: { _all: true } }),
  ]);
  // Dòng không có meetingId dồn chung một nhóm, nhưng mỗi dòng là một mục riêng.
  return meetings.reduce((total, group) => total + (group.meetingId ? 1 : group._count._all), others);
}

export async function loadMeetingInbox(
  db: PrismaClient,
  userId: string,
  view: "all" | "unread" | "archive",
  now = new Date()
): Promise<MeetingInboxItem[]> {
  const recent = daysBefore(now, INBOX_DAYS);
  const rows = await db.notification.findMany({
    where: {
      userId,
      type: { startsWith: MEETING_PREFIX },
      createdAt: { gte: view === "archive" ? daysBefore(now, ARCHIVE_DAYS) : recent },
    },
    select: { id: true, meetingId: true, type: true, message: true, read: true, createdAt: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });

  // Dòng đã xếp mới nhất trước: dòng đầu của mỗi nhóm là mục hiển thị.
  const groups = new Map<string, MeetingInboxItem>();
  for (const { id, ...row } of rows) {
    const key = row.meetingId ?? id;
    const group = groups.get(key);
    if (group) group.read &&= row.read;
    else groups.set(key, { notificationId: id, ...row, live: null });
  }
  const items = [...groups.values()].filter((item) => {
    if (view === "unread") return !item.read;
    return view === "all" || item.createdAt < recent;
  });

  const meetingIds = items.flatMap((item) => item.meetingId ?? []);
  if (meetingIds.length === 0) return items;
  // Lọc ngay trong truy vấn: người ngoài cuộc không đọc được gì của cuộc họp.
  const meetings = await db.meeting.findMany({
    where: { id: { in: meetingIds }, OR: [{ organizerId: userId }, { attendees: { some: { userId } } }] },
    select: {
      id: true,
      title: true,
      startAt: true,
      endAt: true,
      status: true,
      organizerId: true,
      room: { select: { name: true } },
      attendees: { select: { userId: true, response: true } },
    },
  });
  const liveById = new Map<string, MeetingInboxItem["live"]>(
    meetings.map(({ id, title, startAt, endAt, status, organizerId, room, attendees }) => {
      const answered = (response: string) => attendees.filter((attendee) => attendee.response === response).length;
      return [
        id,
        {
          title,
          startAt,
          endAt,
          roomName: room?.name ?? null,
          cancelled: status === "CANCELLED",
          isOrganizer: organizerId === userId,
          myResponse: attendees.find((attendee) => attendee.userId === userId)?.response ?? null,
          accepted: answered("ACCEPTED"),
          declined: answered("DECLINED"),
          pending: answered("PENDING"),
        },
      ];
    })
  );
  return items.map((item) => ({ ...item, live: (item.meetingId && liveById.get(item.meetingId)) || null }));
}

export function awaitingReply({ live }: MeetingInboxItem, now: Date): boolean {
  return !!live && !live.cancelled && live.endAt > now && live.myResponse === "PENDING";
}

const SUMMARY_PARTS: [label: string, matches: (item: MeetingInboxItem) => boolean][] = [
  ["đổi lịch", (item) => item.type === "MEETING_UPDATED"],
  ["đã hủy", (item) => item.type === "MEETING_CANCELLED"],
  // Dòng cũ loại này có thể là đồng ý, nên chỉ tính khi thật sự có người từ chối.
  ["từ chối", (item) => item.type === "MEETING_RESPONSE" && (item.live?.declined ?? 0) > 0],
  ["biên bản", (item) => item.type.startsWith("MEETING_RECAP_")],
  ["nhắc họp", (item) => item.type === "MEETING_REMINDER"],
];

export function meetingInboxSummary(items: MeetingInboxItem[], now: Date): string {
  const waiting = items.filter((item) => awaitingReply(item, now));
  const unread = items.filter((item) => !item.read && !waiting.includes(item));
  return [
    [waiting.length, "lời mời chờ trả lời"] as const,
    ...SUMMARY_PARTS.map(([label, matches]) => [unread.filter(matches).length, label] as const),
  ]
    .filter(([count]) => count > 0)
    .map(([count, label]) => `${count} ${label}`)
    .join(", ");
}

/** Một mục của khối Lịch họp, đã thành chữ sẵn để gửi xuống client. */
export type MeetingInboxEntry = {
  id: string;
  meetingId: string | null;
  type: string;
  message: string;
  read: boolean;
  awaitingReply: boolean;
  details: string | null;
  replies: string | null;
};

function replyCounts({ live }: MeetingInboxItem): string | null {
  if (!live?.isOrganizer || live.cancelled) return null;
  const parts: [number, string][] = [
    [live.accepted, "tham dự"],
    [live.declined, "từ chối"],
    [live.pending, "chưa trả lời"],
  ];
  return parts.filter(([count]) => count > 0).map(([count, label]) => `${count} ${label}`).join(", ") || null;
}

export function meetingInboxBlock(items: MeetingInboxItem[], now: Date): { summary: string; entries: MeetingInboxEntry[] } {
  const unread = items.filter((item) => !item.read).length;
  return {
    summary: meetingInboxSummary(items, now) || (unread > 0 ? `${unread} chưa đọc` : ""),
    entries: items.map((item) => ({
      id: item.notificationId,
      meetingId: item.meetingId,
      type: item.type,
      message: item.message,
      read: item.read,
      awaitingReply: awaitingReply(item, now),
      details:
        item.live &&
        [item.live.cancelled && "Đã hủy", formatMeetingWhen(item.live.startAt, item.live.endAt), item.live.roomName]
          .filter(Boolean)
          .join(" · "),
      replies: replyCounts(item),
    })),
  };
}

export async function markMeetingRead(db: PrismaClient, userId: string, meetingId: string): Promise<void> {
  await db.notification.updateMany({ where: { userId, meetingId, read: false }, data: { read: true } });
}

/** Mục họp: đọc hết cuộc họp đó. Mục khác: chỉ đọc đúng dòng. */
export async function markInboxItemRead(db: PrismaClient, userId: string, notificationId: string): Promise<void> {
  const row = await db.notification.findFirst({
    where: { id: notificationId, userId },
    select: { type: true, meetingId: true },
  });
  if (!row) return;
  if (row.meetingId && row.type.startsWith(MEETING_PREFIX)) return markMeetingRead(db, userId, row.meetingId);
  await db.notification.updateMany({ where: { id: notificationId, userId, read: false }, data: { read: true } });
}
