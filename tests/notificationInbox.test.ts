import assert from "node:assert/strict";
import { test } from "node:test";
import { awaitingReply, dailyMeetingReminder, dailyMeetingReminderRows, meetingInboxBlock, meetingInboxSummary, type MeetingInboxItem } from "../lib/notificationInbox";

const now = new Date("2026-12-24T03:00:00Z");

type Live = NonNullable<MeetingInboxItem["live"]>;

const live = (over: Partial<Live> = {}): Live => ({
  title: "Họp",
  startAt: new Date("2026-12-25T03:00:00Z"),
  endAt: new Date("2026-12-25T04:00:00Z"),
  roomName: null,
  cancelled: false,
  isOrganizer: false,
  myResponse: "ACCEPTED",
  accepted: 1,
  declined: 0,
  pending: 0,
  ...over,
});

const item = (type: string, over: Partial<MeetingInboxItem> = {}): MeetingInboxItem => ({
  notificationId: "n",
  meetingId: "m",
  type,
  message: "Câu",
  read: false,
  createdAt: now,
  live: live(),
  ...over,
});

const pending = (over: Partial<MeetingInboxItem> = {}) =>
  item("MEETING_INVITED", { live: live({ myResponse: "PENDING" }), ...over });

test("the summary lists only what is new", () => {
  const items = [pending(), pending({ read: true }), item("MEETING_UPDATED"), item("MEETING_CANCELLED", { read: true })];
  assert.equal(meetingInboxSummary(items, now), "2 lời mời chờ trả lời, 1 đổi lịch");
  assert.equal(meetingInboxSummary([item("MEETING_UPDATED", { read: true })], now), "");
  assert.equal(meetingInboxSummary([], now), "");
});

test("the summary keeps a fixed order and never counts a waiting invitation twice", () => {
  const items = [
    item("MEETING_REMINDER", { meetingId: null, live: null }),
    item("MEETING_RECAP_READY"),
    item("MEETING_RECAP_SHARED", { live: null }),
    item("MEETING_RESPONSE", { live: live({ declined: 1 }) }),
    item("MEETING_CANCELLED", { live: live({ cancelled: true, myResponse: "PENDING" }) }),
    item("MEETING_UPDATED", { live: live({ myResponse: "PENDING" }) }),
  ];
  assert.equal(
    meetingInboxSummary(items, now),
    "1 lời mời chờ trả lời, 1 đã hủy, 1 từ chối, 2 biên bản, 1 nhắc họp"
  );
});

test("a response counts as a refusal only when someone has declined", () => {
  const items = [item("MEETING_RESPONSE"), item("MEETING_RESPONSE", { live: null })];
  assert.equal(meetingInboxSummary(items, now), "");
});

test("an answered, cancelled or finished meeting is not awaiting a reply", () => {
  assert.equal(awaitingReply(pending(), now), true);
  assert.equal(awaitingReply(pending({ read: true }), now), true);
  assert.equal(awaitingReply(item("MEETING_INVITED"), now), false);
  assert.equal(awaitingReply(item("MEETING_INVITED", { live: live({ myResponse: "DECLINED" }) }), now), false);
  assert.equal(awaitingReply(item("MEETING_INVITED", { live: live({ myResponse: "PENDING", cancelled: true }) }), now), false);
  assert.equal(awaitingReply(item("MEETING_INVITED", { live: live({ myResponse: "PENDING", endAt: now }) }), now), false);
  assert.equal(awaitingReply(item("MEETING_INVITED", { live: live({ myResponse: null }) }), now), false);
  assert.equal(awaitingReply(item("MEETING_INVITED", { live: null }), now), false);
});

test("one reminder covers the whole day", () => {
  const at = (title: string, time: string) => ({ title, startAt: new Date(`2026-12-24T${time}:00+07:00`) });
  assert.equal(dailyMeetingReminder([at("Kickoff", "09:00")]), "Hôm nay bạn có họp “Kickoff” lúc 09:00.");
  const meetings = [at("Tổng kết", "16:30"), at("Kickoff", "09:00"), at("Duyệt KV", "14:00")];
  assert.equal(dailyMeetingReminder(meetings), "Hôm nay bạn có 3 cuộc họp: 09:00 Kickoff, 14:00 Duyệt KV, 16:30 Tổng kết.");
  assert.equal(meetings[0].title, "Tổng kết");
});

test("each person gets one reminder row for the day", () => {
  const meeting = (title: string, time: string, organizerId: string, attendeeIds: string[]) => ({
    title,
    startAt: new Date(`2026-12-24T${time}:00+07:00`),
    organizerId,
    attendees: attendeeIds.map((userId) => ({ userId })),
  });
  const row = (userId: string, message: string) => ({ dedupeKey: `meetings:2026-12-24:${userId}`, userId, type: "MEETING_REMINDER", message });
  const meetings = [meeting("Duyệt KV", "14:00", "an", ["an", "binh"]), meeting("Kickoff", "09:00", "binh", ["an", "chi"])];
  const both = "Hôm nay bạn có 2 cuộc họp: 09:00 Kickoff, 14:00 Duyệt KV.";
  assert.deepEqual(dailyMeetingReminderRows(meetings, "2026-12-24"), [
    row("an", both),
    row("binh", both),
    row("chi", "Hôm nay bạn có họp “Kickoff” lúc 09:00."),
  ]);
  assert.deepEqual(dailyMeetingReminderRows([], "2026-12-24"), []);
});

test("the block header falls back to the unread count", () => {
  const header = (items: MeetingInboxItem[]) => meetingInboxBlock(items, now).summary;
  assert.equal(header([pending(), item("MEETING_INVITED")]), "1 lời mời chờ trả lời");
  assert.equal(header([item("MEETING_INVITED"), item("MEETING_RESPONSE"), item("MEETING_INVITED", { read: true })]), "2 chưa đọc");
  assert.equal(header([item("MEETING_INVITED", { read: true })]), "");
  assert.equal(header([]), "");
});

test("the block shows time and room only when the meeting is visible", () => {
  const entry = (over: Partial<MeetingInboxItem>) => meetingInboxBlock([item("MEETING_INVITED", over)], now).entries[0];
  assert.deepEqual(entry({ live: live({ roomName: "Phòng Lớn", myResponse: "PENDING" }) }), {
    id: "n",
    meetingId: "m",
    type: "MEETING_INVITED",
    message: "Câu",
    read: false,
    awaitingReply: true,
    details: "10:00 – 11:00, Thứ Sáu, 25/12/2026 · Phòng Lớn",
    replies: null,
  });
  assert.equal(entry({}).details, "10:00 – 11:00, Thứ Sáu, 25/12/2026");
  assert.equal(
    entry({ live: live({ roomName: "Phòng Lớn", cancelled: true }) }).details,
    "Đã hủy · 10:00 – 11:00, Thứ Sáu, 25/12/2026 · Phòng Lớn"
  );
  const hidden = entry({ live: null });
  assert.deepEqual([hidden.awaitingReply, hidden.details, hidden.replies], [false, null, null]);
});

test("only the organizer of an active meeting sees reply counts, without zero parts", () => {
  const replies = (over: Partial<Live>) =>
    meetingInboxBlock([item("MEETING_RESPONSE", { live: live({ isOrganizer: true, ...over }) })], now).entries[0].replies;
  assert.equal(replies({ accepted: 5, declined: 1, pending: 1 }), "5 tham dự, 1 từ chối, 1 chưa trả lời");
  assert.equal(replies({ accepted: 0, declined: 0, pending: 3 }), "3 chưa trả lời");
  assert.equal(replies({ accepted: 0 }), null);
  assert.equal(replies({ cancelled: true }), null);
  assert.equal(replies({ isOrganizer: false }), null);
});
