import type { PrismaClient } from "@prisma/client";
import { emailAppUrl, emailSenderAddress, sendEmail, type EmailMessage, type EmailResult } from "@/lib/email";
import { buildMeetingIcs } from "@/lib/meetingIcs";
import { updateEmailAudience, type MeetingChanges } from "@/lib/meetingNotices";
import { formatMeetingWhen } from "@/lib/meetings";
import { prisma } from "@/lib/prisma";

export type MeetingMailKind = "INVITED" | "UPDATED" | "CANCELLED" | "REMOVED";

export type MeetingMailRecipient = { userId: string; name: string; email: string };

export type MeetingMail = { meetingId: string; kind: MeetingMailKind; recipients?: MeetingMailRecipient[] };

/** Hàm gửi thư; test truyền hàm giả để không gọi SMTP */
type Deliver = (message: EmailMessage) => Promise<EmailResult>;

type Person = { id: string; name: string; email: string };
type Account = Person & { isActive: boolean };
type MailedAttendee = { calendarEmailedAt: Date | null; user: Account };

const HEADLINES: Record<MeetingMailKind, string> = {
  INVITED: "Bạn được mời tham dự một cuộc họp",
  UPDATED: "Lịch họp đã được cập nhật",
  CANCELLED: "Cuộc họp đã bị huỷ",
  REMOVED: "Bạn không còn trong danh sách tham dự",
};

/** Mọi thư lịch của một cuộc họp dùng chung tiêu đề và mã luồng để Gmail gom vào một chủ đề */
export function meetingMailThread({
  meetingId,
  title,
  sender,
  firstMail,
}: {
  meetingId: string;
  title: string;
  sender: string;
  firstMail: boolean;
}): { subject: string; messageId?: string; inReplyTo?: string } {
  const root = `<meeting-${meetingId}@${sender.split("@").pop()}>`;
  return { subject: `Lịch họp: ${title}`, ...(firstMail ? { messageId: root } : { inReplyTo: root }) };
}

function toRecipients(people: Account[]): MeetingMailRecipient[] {
  return people
    .filter((person) => person.isActive)
    .map((person) => ({ userId: person.id, name: person.name, email: person.email }));
}

/** Thư huỷ chỉ gửi cho người từng nhận thư lịch, kể cả người đã từ chối vì lịch của họ có thể còn cuộc họp */
export function cancelEmailRecipients(meeting: {
  calendarEmailedAt: Date | null;
  organizer: Account;
  attendees: MailedAttendee[];
}): MeetingMailRecipient[] {
  return toRecipients([
    ...(meeting.calendarEmailedAt ? [meeting.organizer] : []),
    ...meeting.attendees.filter((attendee) => attendee.calendarEmailedAt).map((attendee) => attendee.user),
  ]);
}

/** Các thư cần gửi sau khi sửa cuộc họp, theo thứ tự gửi; không ai cần biết thì mảng rỗng */
export function updateMeetingEmails(input: {
  meetingId: string;
  organizer: Account;
  changes: MeetingChanges;
  added: Person[];
  removed: MailedAttendee[];
  kept: (MailedAttendee & { response: string })[];
}): MeetingMail[] {
  const { meetingId, organizer, changes, added, removed, kept } = input;
  const audience = updateEmailAudience({
    organizerId: organizer.id,
    changes,
    added: added.map((person) => person.id),
    removed: removed.map(({ user, calendarEmailedAt }) => ({ userId: user.id, emailed: calendarEmailedAt !== null })),
    kept: kept.map(({ user, response }) => ({ userId: user.id, response })),
  });
  const people = new Map<string, Account>();
  for (const person of [
    organizer,
    ...added.map((person) => ({ ...person, isActive: true })),
    ...[...removed, ...kept].map((attendee) => attendee.user),
  ]) {
    people.set(person.id, person);
  }
  const mail = (kind: MeetingMailKind, userIds: string[]) => ({
    meetingId,
    kind,
    recipients: toRecipients(userIds.flatMap((id) => people.get(id) ?? [])),
  });
  return [
    mail("UPDATED", audience.updated),
    mail("INVITED", audience.invited),
    mail("REMOVED", audience.removed),
  ].filter((item) => item.recipients.length > 0);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Gửi email lời mời / cập nhật / huỷ họp kèm file .ics.
 * Mặc định gửi cho người tổ chức và mọi người được mời; truyền `recipients`
 * để gửi riêng (ví dụ người vừa bị bỏ khỏi danh sách). Thư mời và cập nhật không gửi khi họp đã huỷ
 * hay cho người không còn trong cuộc họp. Gửi được thư mời hay
 * cập nhật thì đánh dấu người nhận (trừ địa chỉ bị từ chối), để thư huỷ sau này chỉ đến đúng những người đó.
 */
export async function sendMeetingEmail(
  { meetingId, kind, recipients }: MeetingMail,
  deliver: Deliver = sendEmail,
  db: PrismaClient = prisma
): Promise<EmailResult> {
  if (recipients?.length === 0) return { ok: true };
  const sender = emailSenderAddress();
  if (!sender) return { ok: false, error: "Chưa cấu hình email." };

  const meeting = await db.meeting.findUnique({
    where: { id: meetingId },
    include: {
      room: { select: { name: true } },
      organizer: { select: { id: true, name: true, email: true, isActive: true } },
      attendees: {
        select: {
          response: true,
          user: { select: { id: true, name: true, email: true, isActive: true } },
        },
      },
    },
  });
  if (!meeting) return { ok: false, error: "Không tìm thấy cuộc họp." };
  const method = kind === "CANCELLED" || kind === "REMOVED" ? "CANCEL" : "REQUEST";
  if (method === "REQUEST" && meeting.status !== "SCHEDULED") return { ok: true };

  const invited = meeting.attendees
    .filter((attendee) => attendee.user.isActive)
    .map((attendee) => ({ ...toRecipients([attendee.user])[0], accepted: attendee.response === "ACCEPTED" }));
  const everyone = [
    ...toRecipients([meeting.organizer]).map((organizer) => ({ ...organizer, accepted: true })),
    ...invited,
  ];
  const memberIds = new Set([meeting.organizer.id, ...meeting.attendees.map((attendee) => attendee.user.id)]);
  const mailTo = (recipients ?? everyone).filter((person) => method === "CANCEL" || memberIds.has(person.userId));
  const to = [...new Set(mailTo.map((person) => person.email))];
  if (to.length === 0) return { ok: true };

  // Chỉ thư mời lúc tạo họp mang mã gốc: dùng lại mã này thì Gmail coi thư sau là thư lặp và giấu đi.
  const firstMail = kind === "INVITED" && meeting.sequence === 0;
  const when = formatMeetingWhen(meeting.startAt, meeting.endAt);
  const location = meeting.room?.name ?? (meeting.meetingUrl ? "Họp online" : null);
  const baseUrl = emailAppUrl();
  const link = baseUrl ? `${baseUrl}/meetings?focus=${meeting.id}` : null;

  const details: [string, string][] = [
    ["Thời gian", `${when} (giờ Việt Nam)`],
    ["Phòng họp", meeting.room?.name ?? "Không dùng phòng"],
    ...(meeting.meetingUrl ? ([["Link họp", meeting.meetingUrl]] as [string, string][]) : []),
    ["Người tổ chức", meeting.organizer.name],
    ["Người tham dự", invited.map((person) => person.name).join(", ") || "—"],
  ];

  const text = [
    `${HEADLINES[kind]}: ${meeting.title}`,
    "",
    ...details.map(([label, value]) => `${label}: ${value}`),
    ...(meeting.description ? ["", meeting.description] : []),
    ...(link && method === "REQUEST" ? ["", `Xem và phản hồi trong app: ${link}`] : []),
  ].join("\n");

  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.6;color:#27272a;max-width:560px">
<p style="margin:0 0 4px;color:#71717a">${escapeHtml(HEADLINES[kind])}</p>
<h2 style="margin:0 0 16px;font-size:20px;color:#09090b">${escapeHtml(meeting.title)}</h2>
<table style="border-collapse:collapse">${details
    .map(
      ([label, value]) =>
        `<tr><td style="padding:4px 16px 4px 0;color:#71717a;vertical-align:top;white-space:nowrap">${escapeHtml(
          label
        )}</td><td style="padding:4px 0">${escapeHtml(value)}</td></tr>`
    )
    .join("")}</table>
${
  meeting.description
    ? `<p style="margin:16px 0 0;white-space:pre-wrap">${escapeHtml(meeting.description)}</p>`
    : ""
}
${
  link && method === "REQUEST"
    ? `<p style="margin:20px 0 0"><a href="${escapeHtml(
        link
      )}" style="display:inline-block;background:#a8d431;color:#18181b;text-decoration:none;font-weight:600;padding:10px 16px;border-radius:7px">Xem và phản hồi trong app</a></p>`
    : ""
}
</div>`;

  // ORGANIZER là hộp thư gửi của app chứ không phải email cá nhân người tổ chức:
  // lời mời có ORGANIZER khác địa chỉ gửi thường bị ứng dụng lịch bỏ qua.
  const calendar = buildMeetingIcs(
    {
      id: meeting.id,
      title: meeting.title,
      description: meeting.description,
      location,
      url: meeting.meetingUrl,
      startAt: meeting.startAt,
      endAt: meeting.endAt,
      sequence: meeting.sequence,
      organizer: { name: `${meeting.organizer.name} (myCreative)`, email: sender },
      attendees: recipients && kind === "REMOVED" ? recipients : everyone,
    },
    method
  );

  const result = await deliver({
    to,
    ...meetingMailThread({ meetingId, title: meeting.title, sender, firstMail }),
    text,
    html,
    calendar: { method, content: calendar },
  });
  if (method === "REQUEST" && (result.ok || result.rejected)) {
    const rejected = new Set(result.ok ? [] : result.rejected?.map((email) => email.toLowerCase()));
    const calendarEmailedAt = new Date();
    const userIds = mailTo.filter((person) => !rejected.has(person.email.toLowerCase())).map((person) => person.userId);
    await db.meetingAttendee.updateMany({ where: { meetingId, userId: { in: userIds } }, data: { calendarEmailedAt } });
    await db.meeting.updateMany({ where: { id: meetingId, organizerId: { in: userIds } }, data: { calendarEmailedAt } });
    // Họp bị huỷ trong lúc thư đang gửi: lượt gửi thư huỷ kia chưa thấy ai được đánh dấu, nên gửi ở đây.
    // Hai lượt trùng giờ có thể gửi hai thư huỷ; thư huỷ không vào lại nhánh này nên không lặp.
    const current = await db.meeting.findUnique({ where: { id: meetingId }, select: { status: true } });
    if (current?.status === "CANCELLED") await sendCancellationEmails([meetingId], deliver, db);
  }
  return result;
}

/** Gửi lần lượt để thư sau thấy thư trước đã đi; thư lỗi chỉ cảnh báo, không chặn thư kế tiếp */
export async function sendMeetingEmails(
  mails: MeetingMail[],
  deliver: Deliver = sendEmail,
  db: PrismaClient = prisma
): Promise<void> {
  for (const mail of mails) {
    try {
      const result = await sendMeetingEmail(mail, deliver, db);
      if (!result.ok) console.warn("Meeting email delivery could not be completed.");
    } catch {
      console.warn("Meeting email delivery could not be completed.");
    }
  }
}

/** Đọc người đã nhận thư ngay trước khi gửi: đặt xong huỷ liền vẫn có thư huỷ nếu thư mời đã kịp đi */
export async function sendCancellationEmails(
  meetingIds: string[],
  deliver: Deliver = sendEmail,
  db: PrismaClient = prisma
): Promise<void> {
  const user = { select: { id: true, name: true, email: true, isActive: true } };
  for (const meetingId of meetingIds) {
    try {
      const meeting = await db.meeting.findUnique({
        where: { id: meetingId },
        select: {
          calendarEmailedAt: true,
          organizer: user,
          attendees: { select: { calendarEmailedAt: true, user } },
        },
      });
      if (!meeting) continue;
      await sendMeetingEmails([{ meetingId, kind: "CANCELLED", recipients: cancelEmailRecipients(meeting) }], deliver, db);
    } catch {
      console.warn("Meeting email delivery could not be completed.");
    }
  }
}
