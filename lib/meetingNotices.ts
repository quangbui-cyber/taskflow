// Quy tắc thuần: cuộc họp đổi thì ai nhận câu gì và ai nhận email. Không đọc ghi database.

export type MeetingNoticeType =
  | "MEETING_INVITED"
  | "MEETING_UPDATED"
  | "MEETING_CANCELLED"
  | "MEETING_RESPONSE"
  | "MEETING_RECAP_PROMPT"
  | "MEETING_RECAP_READY"
  | "MEETING_RECAP_FAILED"
  | "MEETING_RECAP_SHARED";

export type MeetingNotice = { userId: string; type: MeetingNoticeType; message: string };

export type MeetingSnapshot = {
  title: string;
  description: string | null;
  startAt: Date;
  endAt: Date;
  roomId: string | null;
  meetingUrl: string | null;
  recorderId: string | null;
  attendeeIds: string[];
};

export type MeetingChanges = { any: boolean; time: boolean; place: boolean };

type KeptAttendee = { userId: string; response: string };

export function meetingChanges(before: MeetingSnapshot, after: MeetingSnapshot): MeetingChanges {
  const time =
    before.startAt.getTime() !== after.startAt.getTime() ||
    before.endAt.getTime() !== after.endAt.getTime();
  const place = before.roomId !== after.roomId || before.meetingUrl !== after.meetingUrl;
  const attendees = (snapshot: MeetingSnapshot) => [...snapshot.attendeeIds].sort().join();
  const any =
    time ||
    place ||
    before.title !== after.title ||
    before.description !== after.description ||
    before.recorderId !== after.recorderId ||
    attendees(before) !== attendees(after);
  return { any, time, place };
}

/** Mỗi người một mục (mục khai báo trước được giữ) và không bao giờ báo cho chính người thao tác */
function onePerPerson(notices: MeetingNotice[], actorId: string): MeetingNotice[] {
  const byUser = new Map<string, MeetingNotice>();
  for (const notice of notices) {
    if (notice.userId !== actorId && !byUser.has(notice.userId)) byUser.set(notice.userId, notice);
  }
  return [...byUser.values()];
}

function invitation(
  userId: string,
  actorName: string,
  title: string,
  detail: string,
  isRecorder: boolean
): MeetingNotice {
  const role = isRecorder ? " và giao bạn ghi biên bản" : "";
  return {
    userId,
    type: "MEETING_INVITED",
    message: `${actorName} mời bạn họp “${title}” ${detail}${role}`,
  };
}

/** Đổi giờ thì hỏi lại tất cả; chỉ đổi phòng hay link thì người đã từ chối không cần biết */
function hearsSchedule(changes: MeetingChanges, response: string) {
  return changes.time || (changes.place && response !== "DECLINED");
}

export function invitationNotices(input: {
  actorId: string;
  actorName: string;
  title: string;
  detail: string;
  attendeeIds: string[];
  recorderId: string | null;
}): MeetingNotice[] {
  return onePerPerson(
    input.attendeeIds.map((userId) =>
      invitation(userId, input.actorName, input.title, input.detail, userId === input.recorderId)
    ),
    input.actorId
  );
}

export function updateNotices(input: {
  actorId: string;
  actorName: string;
  title: string;
  when: string;
  organizerId: string;
  changes: MeetingChanges;
  added: string[];
  removed: string[];
  kept: KeptAttendee[];
  newRecorderId: string | null;
}): MeetingNotice[] {
  const { actorName, title, when, changes, newRecorderId } = input;
  const added = input.added.map((userId) =>
    invitation(userId, actorName, title, `lúc ${when}`, userId === newRecorderId)
  );
  const removed = input.removed.map(
    (userId): MeetingNotice => ({
      userId,
      type: "MEETING_CANCELLED",
      message: `Bạn không còn trong danh sách tham dự cuộc họp “${title}”`,
    })
  );
  // Người tổ chức không có phản hồi nên luôn được báo khi người khác (admin) đổi lịch.
  const current = [{ userId: input.organizerId, response: "ACCEPTED" }, ...input.kept].flatMap(
    ({ userId, response }): MeetingNotice[] => {
      const isRecorder = userId === newRecorderId;
      let message: string;
      if (hearsSchedule(changes, response)) {
        const role = isRecorder ? " và giao bạn ghi biên bản" : "";
        message = `${actorName} đã đổi lịch họp “${title}”: ${when}${role}`;
      } else if (isRecorder) {
        message = `${actorName} giao bạn ghi biên bản cuộc họp “${title}”`;
      } else {
        return [];
      }
      return [{ userId, type: "MEETING_UPDATED", message }];
    }
  );
  return onePerPerson([...added, ...removed, ...current], input.actorId);
}

export function updateEmailAudience(input: {
  organizerId: string;
  changes: MeetingChanges;
  added: string[];
  removed: { userId: string; emailed: boolean }[];
  kept: KeptAttendee[];
}): { updated: string[]; invited: string[]; removed: string[] } {
  const { changes } = input;
  const updated =
    changes.time || changes.place
      ? [
          input.organizerId,
          ...input.kept
            .filter((attendee) => hearsSchedule(changes, attendee.response))
            .map((attendee) => attendee.userId),
        ]
      : [];
  return {
    updated: [...new Set(updated)],
    invited: [...new Set(input.added)],
    // Chưa từng nhận thư mời thì không gửi thư báo bị bỏ.
    removed: input.removed.filter((attendee) => attendee.emailed).map((attendee) => attendee.userId),
  };
}
