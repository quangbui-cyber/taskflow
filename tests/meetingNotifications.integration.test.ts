import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { after, before, describe, test } from "node:test";
import { PrismaClient } from "@prisma/client";
import type { EmailMessage, EmailResult } from "../lib/email";
import { sendCancellationEmails, sendMeetingEmail, sendMeetingEmails, type MeetingMail } from "../lib/meetingMail";
import { invitationNotices, updateNotices, type MeetingNotice } from "../lib/meetingNotices";
import { ensureQuietMeetingItem, groupPushes, meetingThreadKey, notifyMeeting, readCancelledSessions, saveMeetingNotices, saveMeetingResponse } from "../lib/meetingNotify";
import { nextMeetingStartPromptAt, sendMeetingStartPrompts } from "../lib/meetingStartPrompts";
import { autoReadPastMeetings, countUnread, loadMeetingInbox, markInboxItemRead, markMeetingRead, meetingInboxSummary } from "../lib/notificationInbox";

const databaseUrl = process.env.TASKFLOW_TEST_DATABASE_URL;

describe("meeting notifications on PostgreSQL", { skip: !databaseUrl }, () => {
  let db: PrismaClient<{ log: [{ emit: "event"; level: "query" }] }>;
  const queries: string[] = [];
  const userIds: string[] = [];

  before(() => {
    const url = new URL(databaseUrl!);
    assert.equal(url.hostname, "127.0.0.1", "Integration tests require an isolated local database");
    assert.match(url.pathname, /^\/taskflow_meeting_notice_test(?:_|$)/);
    db = new PrismaClient({ datasources: { db: { url: databaseUrl } }, log: [{ emit: "event", level: "query" }] });
    db.$on("query", (event) => queries.push(event.query));
    // Nhắc ghi biên bản chỉ chạy khi đã cấu hình biên bản AI; giá trị giả, test không gọi dịch vụ nào.
    for (const name of ["GROQ_API_KEY", "GEMINI_API_KEY", "BLOB_READ_WRITE_TOKEN"]) process.env[name] = "test";
  });

  // Xoá người dùng kéo theo họp họ tổ chức và thông báo của họ (cascade).
  after(async () => {
    await db.user.deleteMany({ where: { id: { in: userIds } } });
    await db.$disconnect();
  });

  async function createUser() {
    const user = await db.user.create({ data: { name: "Meeting notice test", email: `${randomUUID()}@test.invalid`, passwordHash: "unused" } });
    userIds.push(user.id);
    return user.id;
  }

  async function createMeeting() {
    const organizerId = await createUser();
    const meeting = await db.meeting.create({ data: { title: "Meeting notice test", startAt: new Date(), endAt: new Date(), organizerId } });
    return meeting.id;
  }

  const itemsFor = (userId: string) => db.notification.findMany({ where: { userId } });
  const invited = (userId: string, message = "Mời họp"): MeetingNotice => ({ userId, type: "MEETING_INVITED", message });

  test("events on one meeting reuse one inbox item", async () => {
    const meetingId = await createMeeting();
    const userId = await createUser();
    await saveMeetingNotices(db, meetingId, [invited(userId)]);
    await saveMeetingNotices(db, meetingId, [{ userId, type: "MEETING_UPDATED", message: "Đổi giờ" }]);
    await saveMeetingNotices(db, meetingId, [{ userId, type: "MEETING_CANCELLED", message: "Hủy họp" }]);
    const items = await itemsFor(userId);
    assert.equal(items.length, 1);
    assert.equal(items[0].dedupeKey, `meeting-thread:${meetingId}:${userId}`);
    assert.equal(items[0].meetingId, meetingId);
    assert.equal(items[0].type, "MEETING_CANCELLED");
    assert.equal(items[0].message, "Hủy họp");
  });

  test("a loud event returns a read item to unread and to the top", async () => {
    const meetingId = await createMeeting();
    const userId = await createUser();
    await saveMeetingNotices(db, meetingId, [invited(userId)], new Date("2026-12-01T01:00:00Z"));
    await db.notification.updateMany({ where: { userId }, data: { read: true } });
    const now = new Date("2026-12-02T01:00:00Z");
    await saveMeetingNotices(db, meetingId, [invited(userId, "Mời lại")], now);
    const [item] = await itemsFor(userId);
    assert.equal(item.read, false);
    assert.deepEqual(item.createdAt, now);
  });

  test("a quiet item is created read and never disturbs an existing one", async () => {
    const meetingId = await createMeeting();
    const userId = await createUser();
    const now = new Date("2026-12-01T01:00:00Z");
    await ensureQuietMeetingItem(db, meetingId, invited(userId), now);
    const [created, ...rest] = await itemsFor(userId);
    assert.equal(rest.length, 0);
    assert.equal(created.dedupeKey, meetingThreadKey(meetingId, userId));
    assert.equal(created.meetingId, meetingId);
    assert.equal(created.read, true);
    assert.deepEqual(created.createdAt, now);

    await saveMeetingNotices(db, meetingId, [invited(userId, "Chưa đọc")], now);
    const before = await itemsFor(userId);
    await ensureQuietMeetingItem(db, meetingId, { userId, type: "MEETING_UPDATED", message: "Lặng lẽ" }, new Date("2026-12-03T01:00:00Z"));
    assert.deepEqual(await itemsFor(userId), before);

    const otherId = await createUser();
    await Promise.all(Array.from({ length: 10 }, () => ensureQuietMeetingItem(db, meetingId, invited(otherId))));
    assert.equal((await itemsFor(otherId)).length, 1);
  });

  test("concurrent notices keep one item per person", async () => {
    await Promise.all(Array.from({ length: 10 }, () => db.$queryRaw`SELECT pg_sleep(0.05)::text`)); // mở sẵn pool để các lệnh chạy đè nhau thật
    const userId = await createUser();
    const otherId = await createUser();
    queries.length = 0;
    for (let round = 0; round < 10; round++) {
      // Mỗi vòng một cuộc họp mới: 10 lệnh cùng gặp dòng chưa tồn tại, người nhận xếp ngược nhau.
      const meetingId = await createMeeting();
      await Promise.all(Array.from({ length: 10 }, (_, i) => {
        const notices = [invited(userId), invited(otherId)];
        return saveMeetingNotices(db, meetingId, i % 2 ? notices.reverse() : notices);
      }));
      assert.equal(await db.notification.count({ where: { meetingId, userId } }), 1);
      assert.equal(await db.notification.count({ where: { meetingId, userId: otherId } }), 1);
    }
    // Upsert phải do PostgreSQL xử lý, không phải Prisma đọc rồi mới ghi.
    const writes = queries.filter((query) => query.startsWith('INSERT INTO "public"."Notification"'));
    assert.equal(writes.length, 200);
    assert.ok(writes.every((query) => query.includes("ON CONFLICT")));
  });

  test("a person listed twice gets only the first notice", async () => {
    const meetingId = await createMeeting();
    const userId = await createUser();
    queries.length = 0;
    await saveMeetingNotices(db, meetingId, [invited(userId, "Câu đầu"), { userId, type: "MEETING_UPDATED", message: "Câu sau" }]);
    const [item, ...rest] = await itemsFor(userId);
    assert.equal(rest.length, 0);
    assert.equal(item.type, "MEETING_INVITED");
    assert.equal(item.message, "Câu đầu");
    assert.equal(queries.filter((query) => query.startsWith('INSERT INTO "public"."Notification"')).length, 1);
  });

  test("different meetings and different people stay separate", async () => {
    const meetings = [await createMeeting(), await createMeeting()];
    const people = [await createUser(), await createUser()];
    for (const meetingId of meetings) await saveMeetingNotices(db, meetingId, people.map((userId) => invited(userId)));
    assert.equal(await db.notification.count({ where: { userId: { in: people } } }), 4);
  });

  test("an empty notice list does nothing", async () => {
    const meetingId = await createMeeting();
    await saveMeetingNotices(db, meetingId, []);
    await notifyMeeting(meetingId, []); // ngoài request, gọi after() sẽ ném lỗi
    assert.equal(await db.notification.count({ where: { meetingId } }), 0);
  });

  const inboxNow = new Date("2026-12-24T03:00:00Z");
  const daysBefore = (days: number) => new Date(inboxNow.getTime() - days * 24 * 60 * 60 * 1000);

  /** Một dòng như code cũ ghi: không dedupeKey */
  function addRow(userId: string, over: { type?: string; meetingId?: string; message?: string; read?: boolean; createdAt?: Date } = {}) {
    return db.notification.create({
      data: { userId, type: "MEETING_INVITED", message: "Mời họp", createdAt: daysBefore(1), ...over },
    });
  }

  const unreadCount = (userId: string) => db.notification.count({ where: { userId, read: false } });

  test("old and new items of one meeting count once", async () => {
    const meetingId = await createMeeting();
    const userId = await createUser();
    await addRow(userId, { meetingId, createdAt: daysBefore(3) });
    await addRow(userId, { meetingId, createdAt: daysBefore(2) });
    await saveMeetingNotices(db, meetingId, [{ userId, type: "MEETING_UPDATED", message: "Câu mới nhất" }], daysBefore(1));
    assert.equal(await countUnread(db, userId, inboxNow), 1);
    const items = await loadMeetingInbox(db, userId, "unread", inboxNow);
    assert.equal(items.length, 1);
    const newest = await db.notification.findUniqueOrThrow({ where: { dedupeKey: meetingThreadKey(meetingId, userId) } });
    assert.equal(items[0].notificationId, newest.id);
    assert.equal(items[0].meetingId, meetingId);
    assert.equal(items[0].type, "MEETING_UPDATED");
    assert.equal(items[0].message, "Câu mới nhất");
    assert.equal(items[0].read, false);
    assert.deepEqual(items[0].createdAt, daysBefore(1));
  });

  test("a quiet newest row keeps the meeting unread while an older row is", async () => {
    const meetingId = await createMeeting();
    const userId = await createUser();
    await addRow(userId, { meetingId, createdAt: daysBefore(2) });
    await ensureQuietMeetingItem(db, meetingId, invited(userId, "Lặng lẽ"), daysBefore(1));
    assert.equal(await countUnread(db, userId, inboxNow), 1);
    const [item] = await loadMeetingInbox(db, userId, "unread", inboxNow);
    assert.equal(item.message, "Lặng lẽ");
    assert.equal(item.read, false);
  });

  test("reading one item reads the whole meeting", async () => {
    const meetingId = await createMeeting();
    const otherMeetingId = await createMeeting();
    const userId = await createUser();
    const otherId = await createUser();
    await addRow(userId, { meetingId, createdAt: daysBefore(10) });
    const row = await addRow(userId, { meetingId });
    await addRow(userId, { meetingId });
    await addRow(userId, { meetingId: otherMeetingId });
    await addRow(otherId, { meetingId });
    await markInboxItemRead(db, otherId, row.id); // dòng của người khác: không làm gì
    assert.equal(await unreadCount(userId), 4);
    assert.equal(await unreadCount(otherId), 1);
    await markInboxItemRead(db, userId, row.id);
    assert.equal(await unreadCount(userId), 1);
    assert.equal(await unreadCount(otherId), 1);
    await markMeetingRead(db, userId, otherMeetingId);
    assert.equal(await unreadCount(userId), 0);
    assert.equal(await unreadCount(otherId), 1);
  });

  test("reading a work item or a meeting row without a meeting reads only that row", async () => {
    const userId = await createUser();
    const task = await addRow(userId, { type: "TASK_ASSIGNED" });
    await addRow(userId, { type: "TASK_ASSIGNED" });
    const reminder = await addRow(userId, { type: "MEETING_REMINDER" });
    await addRow(userId, { type: "MEETING_REMINDER" });
    assert.equal(await countUnread(db, userId, inboxNow), 4);
    assert.equal((await loadMeetingInbox(db, userId, "unread", inboxNow)).length, 2);
    await markInboxItemRead(db, userId, task.id);
    await markInboxItemRead(db, userId, reminder.id);
    await markInboxItemRead(db, userId, "missing");
    assert.equal(await unreadCount(userId), 2);
  });

  test("unread older than seven days is not counted", async () => {
    const meetingId = await createMeeting();
    const userId = await createUser();
    await addRow(userId, { meetingId, createdAt: daysBefore(8) });
    await addRow(userId, { type: "TASK_ASSIGNED", createdAt: daysBefore(8) });
    assert.equal(await countUnread(db, userId, inboxNow), 0);
    assert.deepEqual(await loadMeetingInbox(db, userId, "unread", inboxNow), []);
    assert.deepEqual(await loadMeetingInbox(db, userId, "all", inboxNow), []);
    const [item, ...rest] = await loadMeetingInbox(db, userId, "archive", inboxNow);
    assert.equal(rest.length, 0);
    assert.equal(item.read, false);
  });

  test("each view judges a meeting by its newest row and its own window", async () => {
    const [recent, old, gone] = [await createMeeting(), await createMeeting(), await createMeeting()];
    const userId = await createUser();
    await addRow(userId, { meetingId: recent, createdAt: daysBefore(9) });
    await addRow(userId, { meetingId: recent, createdAt: daysBefore(2), read: true });
    await addRow(userId, { meetingId: old, createdAt: daysBefore(12) });
    await addRow(userId, { meetingId: old, createdAt: daysBefore(10), read: true });
    await addRow(userId, { meetingId: gone, createdAt: daysBefore(31) });
    const all = await loadMeetingInbox(db, userId, "all", inboxNow);
    assert.deepEqual(all.map((item) => [item.meetingId, item.read]), [[recent, true]]);
    const archive = await loadMeetingInbox(db, userId, "archive", inboxNow);
    assert.deepEqual(archive.map((item) => [item.meetingId, item.read]), [[old, false]]);
    assert.equal(await countUnread(db, userId, inboxNow), 0);
  });

  test("live data is current and newest comes first", async () => {
    const organizerId = await createUser();
    const userId = await createUser();
    const declinedId = await createUser();
    const acceptedId = await createUser();
    const startAt = new Date("2026-12-25T03:00:00Z");
    const endAt = new Date("2026-12-25T04:00:00Z");
    const room = await db.meetingRoom.create({ data: { name: `Room ${randomUUID()}` } });
    try {
      const meeting = await db.meeting.create({
        data: {
          title: "Kế hoạch tuần", startAt, endAt, organizerId, roomId: room.id, status: "CANCELLED",
          attendees: { create: [{ userId }, { userId: declinedId, response: "DECLINED" }, { userId: acceptedId, response: "ACCEPTED" }] },
        },
      });
      const other = await createMeeting();
      await addRow(userId, { meetingId: meeting.id, createdAt: daysBefore(1) });
      await addRow(userId, { meetingId: other, createdAt: daysBefore(2) });
      await addRow(organizerId, { meetingId: meeting.id });
      const items = await loadMeetingInbox(db, userId, "all", inboxNow);
      assert.deepEqual(items.map((item) => item.meetingId), [meeting.id, other]);
      const counts = { title: "Kế hoạch tuần", startAt, endAt, roomName: room.name, cancelled: true, accepted: 1, declined: 1, pending: 1 };
      assert.deepEqual(items[0].live, { ...counts, isOrganizer: false, myResponse: "PENDING" });
      const [organized] = await loadMeetingInbox(db, organizerId, "all", inboxNow);
      assert.deepEqual(organized.live, { ...counts, isOrganizer: true, myResponse: null });
    } finally {
      await db.meetingRoom.delete({ where: { id: room.id } });
    }
  });

  test("a removed attendee sees only the message", async () => {
    const meetingId = await createMeeting();
    const userId = await createUser();
    await db.meetingAttendee.create({ data: { meetingId, userId } });
    await addRow(userId, { meetingId, message: "Bạn được mời" });
    assert.notEqual((await loadMeetingInbox(db, userId, "all", inboxNow))[0].live, null);
    await db.meetingAttendee.deleteMany({ where: { meetingId, userId } });
    const [item] = await loadMeetingInbox(db, userId, "all", inboxNow);
    assert.equal(item.live, null);
    assert.equal(item.message, "Bạn được mời");
  });

  test("work and meetings add up", async () => {
    const userId = await createUser();
    for (const type of ["TASK_ASSIGNED", "COMMENT", "COMMENT"]) await addRow(userId, { type });
    for (const meetingId of [await createMeeting(), await createMeeting()]) {
      await addRow(userId, { meetingId });
      await addRow(userId, { meetingId, type: "MEETING_UPDATED" });
    }
    await addRow(userId, { type: "TASK_ASSIGNED", read: true });
    assert.equal(await countUnread(db, userId, inboxNow), 5);
  });

  const hour = 60 * 60 * 1000;

  // Mốc năm 2001: tự đọc quét cả bảng, mốc xa quá khứ thì chỉ dòng của các test này đủ điều kiện.
  const readNow = new Date("2001-03-10T03:00:00Z"); // 10:00 giờ VN
  const ago = (hours: number) => new Date(readNow.getTime() - hours * hour);

  async function meetingEnding(endAt: Date, over: { status?: string; cancelledAt?: Date } = {}) {
    const organizerId = await createUser();
    const startAt = new Date(endAt.getTime() - hour);
    return (await db.meeting.create({ data: { title: "Auto read", organizerId, startAt, endAt, ...over } })).id;
  }

  const readFlags = async (ids: string[]) => {
    const rows = await db.notification.findMany({ where: { id: { in: ids } }, select: { id: true, read: true } });
    return ids.map((id) => rows.find((row) => row.id === id)!.read);
  };

  test("past meetings read themselves after a day", async () => {
    const userId = await createUser();
    const ended = await meetingEnding(ago(25));
    const cancelled = await meetingEnding(ago(-48), { status: "CANCELLED", cancelledAt: ago(25) });
    const justEnded = await meetingEnding(ago(23));
    const justCancelled = await meetingEnding(ago(-48), { status: "CANCELLED", cancelledAt: ago(23) });
    const rows = [];
    for (const [meetingId, type] of [
      [ended, "MEETING_INVITED"],
      [cancelled, "MEETING_CANCELLED"],
      [ended, "MEETING_RECAP_PROMPT"],
      [justEnded, "MEETING_INVITED"],
      [justCancelled, "MEETING_CANCELLED"],
      [ended, "TASK_ASSIGNED"],
    ]) rows.push((await addRow(userId, { meetingId, type, createdAt: ago(72) })).id);
    assert.equal(await autoReadPastMeetings(db, readNow), 3);
    assert.deepEqual(await readFlags(rows), [true, true, true, false, false, false]);
    assert.equal(await autoReadPastMeetings(db, readNow), 0);
  });

  test("recap items and recent items stay unread", async () => {
    const userId = await createUser();
    const meetingId = await meetingEnding(ago(5 * 24));
    const rows = [];
    for (const type of ["MEETING_RECAP_READY", "MEETING_RECAP_FAILED", "MEETING_RECAP_SHARED"]) {
      rows.push((await addRow(userId, { meetingId, type, createdAt: ago(72) })).id);
    }
    rows.push((await addRow(userId, { meetingId, createdAt: ago(23) })).id);
    await autoReadPastMeetings(db, readNow);
    assert.deepEqual(await readFlags(rows), [false, false, false, false]);
  });

  test("yesterday's reminder reads itself", async () => {
    const userId = await createUser();
    const rows = [];
    // 23:59 hôm trước và 00:00 hôm nay theo giờ VN.
    for (const createdAt of ["2001-03-09T16:59:00Z", "2001-03-09T17:00:00Z"]) {
      rows.push((await addRow(userId, { type: "MEETING_REMINDER", createdAt: new Date(createdAt) })).id);
    }
    assert.equal(await autoReadPastMeetings(db, readNow), 1);
    assert.deepEqual(await readFlags(rows), [true, false]);
  });

  /** Họp vừa bắt đầu một phút. Mỗi test một mốc giờ riêng vì lượt nhắc quét mọi cuộc họp trong database. */
  async function createStartedMeeting(now: Date, attendeeIds: string[] = []) {
    const organizerId = await createUser();
    const { id } = await db.meeting.create({
      data: {
        title: "Kickoff", organizerId, startAt: new Date(now.getTime() - 60_000), endAt: new Date(now.getTime() + hour),
        attendees: { create: attendeeIds.map((userId) => ({ userId })) },
      },
    });
    return { id, organizerId };
  }

  const promptedAt = async (id: string) => (await db.meeting.findUniqueOrThrow({ where: { id } })).startPromptedAt;

  test("the start prompt goes out once and reuses the meeting item", async () => {
    const runs = {
      "one after the other": async (now: Date) => [await sendMeetingStartPrompts(now, db), await sendMeetingStartPrompts(now, db)],
      "at the same time": (now: Date) => Promise.all([sendMeetingStartPrompts(now, db), sendMeetingStartPrompts(now, db)]),
    };
    for (const [index, [name, run]] of Object.entries(runs).entries()) {
      const now = new Date(Date.UTC(2031, 0, 1 + index));
      const recorderId = await createUser();
      const meeting = await createStartedMeeting(now, [recorderId]);
      await db.meeting.update({ where: { id: meeting.id }, data: { recorderId } });
      await saveMeetingNotices(db, meeting.id, [invited(recorderId)]);
      const results = await run(now);
      assert.equal(results.reduce((total, result) => total + result.prompted, 0), 1, name);
      const [item, ...rest] = await itemsFor(recorderId);
      assert.equal(rest.length, 0, name);
      assert.equal(item.type, "MEETING_RECAP_PROMPT");
      assert.equal(item.dedupeKey, meetingThreadKey(meeting.id, recorderId));
      assert.equal(item.read, false);
      assert.equal((await itemsFor(meeting.organizerId)).length, 0);
      assert.deepEqual(await promptedAt(meeting.id), now);
    }
  });

  test("a prompt that could not be saved is retried without holding back the others", async () => {
    const now = new Date(Date.UTC(2031, 1, 1));
    const broken = await createStartedMeeting(now);
    const healthy = await createStartedMeeting(now);
    const failing = new Proxy(db, {
      get(target, property) {
        if (property !== "notification") return Reflect.get(target, property);
        return {
          upsert: (args: Parameters<typeof db.notification.upsert>[0]) =>
            args.create.meetingId === broken.id ? Promise.reject(new Error("save failed")) : db.notification.upsert(args),
        };
      },
    });
    assert.deepEqual(await sendMeetingStartPrompts(now, failing), { prompted: 1 });
    assert.equal(await promptedAt(broken.id), null);
    assert.deepEqual(await promptedAt(healthy.id), now);
    // Cron phải thức ở phút kế tiếp, không ngủ đến cuộc họp sau.
    assert.ok((await nextMeetingStartPromptAt(now, db))! < now);

    const nextMinute = new Date(now.getTime() + 60_000);
    assert.deepEqual(await sendMeetingStartPrompts(nextMinute, db), { prompted: 1 });
    assert.equal((await itemsFor(broken.organizerId)).length, 1);
    assert.equal((await itemsFor(healthy.organizerId)).length, 1);
    assert.equal(await nextMeetingStartPromptAt(nextMinute, db), null);
  });

  test("an eight-person meeting leaves one item each", async () => {
    const now = new Date(Date.UTC(2031, 2, 1));
    const attendeeIds: string[] = [];
    for (let i = 0; i < 7; i++) attendeeIds.push(await createUser());
    const { id, organizerId } = await createStartedMeeting(now, attendeeIds);
    const actor = { actorId: organizerId, actorName: "Lan", title: "Kickoff" };
    const everyoneAccepts = async () => {
      for (const userId of attendeeIds) {
        assert.deepEqual(await saveMeetingResponse(db, { id, title: "Kickoff", organizerId }, { id: userId, name: "An" }, "ACCEPTED"), []);
        await markMeetingRead(db, userId, id);
      }
      assert.equal(await db.notification.count({ where: { meetingId: id, read: false } }), 0);
    };
    await saveMeetingNotices(db, id, invitationNotices({ ...actor, detail: "lúc 09:00", attendeeIds, recorderId: null }));
    await everyoneAccepts();
    await saveMeetingNotices(db, id, updateNotices({
      ...actor, when: "10:00", organizerId, changes: { any: true, time: true, place: false }, added: [], removed: [],
      kept: attendeeIds.map((userId) => ({ userId, response: "ACCEPTED" })), newRecorderId: null,
    }));
    assert.equal(await db.notification.count({ where: { meetingId: id, read: false } }), 7);
    await everyoneAccepts();
    assert.deepEqual(await sendMeetingStartPrompts(now, db), { prompted: 1 });
    await saveMeetingNotices(db, id, [{ userId: organizerId, type: "MEETING_RECAP_READY", message: "Biên bản đã xong" }]);
    await saveMeetingNotices(db, id, attendeeIds.map((userId) => ({ userId, type: "MEETING_RECAP_SHARED", message: "Đã có biên bản" })));
    for (const userId of [organizerId, ...attendeeIds]) {
      const items = await itemsFor(userId);
      assert.deepEqual(items.map((item) => item.type), [userId === organizerId ? "MEETING_RECAP_READY" : "MEETING_RECAP_SHARED"]);
    }
    assert.equal(await db.notification.count({ where: { meetingId: id } }), 8);
  });

  /** Người tổ chức, cuộc họp và cách một người dự trả lời */
  async function responseSetup() {
    const organizerId = await createUser();
    const { id } = await db.meeting.create({ data: { title: "Kickoff", startAt: new Date(), endAt: new Date(), organizerId } });
    const respond = (person: { id: string; name: string }, response: "ACCEPTED" | "DECLINED") =>
      saveMeetingResponse(db, { id, title: "Kickoff", organizerId }, person, response);
    return { id, organizerId, respond, an: { id: "an", name: "An" }, binh: { id: "binh", name: "Bình" } };
  }

  test("accepting after declining corrects the organizer's item silently", async () => {
    const { organizerId, respond, an } = await responseSetup();
    const declined = { userId: organizerId, type: "MEETING_RESPONSE", message: "An từ chối tham dự cuộc họp “Kickoff”" };
    assert.deepEqual(await respond(an, "DECLINED"), [declined]);
    const [before] = await itemsFor(organizerId);
    assert.equal(before.message, declined.message);
    assert.equal(before.read, false);
    assert.deepEqual(await respond(an, "ACCEPTED"), []);
    assert.deepEqual(await itemsFor(organizerId), [{ ...before, message: "An sẽ tham dự cuộc họp “Kickoff”", read: true }]);
  });

  test("accepting leaves an item overwritten since the decline unchanged", async () => {
    const overwrites = {
      "another decline": ({ respond, binh }: Awaited<ReturnType<typeof responseSetup>>) => respond(binh, "DECLINED"),
      "a schedule change": ({ id, organizerId }: Awaited<ReturnType<typeof responseSetup>>) =>
        saveMeetingNotices(db, id, [{ userId: organizerId, type: "MEETING_UPDATED", message: "Đổi giờ" }]),
    };
    for (const [name, overwrite] of Object.entries(overwrites)) {
      const setup = await responseSetup();
      await setup.respond(setup.an, "DECLINED");
      await overwrite(setup);
      const before = await itemsFor(setup.organizerId);
      assert.equal(before.length, 1);
      await setup.respond(setup.an, "ACCEPTED");
      assert.deepEqual(await itemsFor(setup.organizerId), before, name);
    }
  });

  test("correcting a decline keeps the item unread while someone else is declined", async () => {
    const { id, organizerId, respond, an } = await responseSetup();
    const binh = { id: await createUser(), name: "Bình" };
    await db.meetingAttendee.create({ data: { meetingId: id, userId: binh.id, response: "DECLINED" } });
    await respond(binh, "DECLINED");
    await respond(an, "DECLINED");
    await respond(an, "ACCEPTED");
    const [item, ...rest] = await itemsFor(organizerId);
    assert.equal(rest.length, 0);
    assert.deepEqual([item.message, item.read], ["An sẽ tham dự cuộc họp “Kickoff”", false]);

    await db.meetingAttendee.updateMany({ where: { meetingId: id }, data: { response: "ACCEPTED" } });
    await respond(an, "DECLINED");
    await respond(an, "ACCEPTED");
    assert.equal((await itemsFor(organizerId))[0].read, true);
  });

  /** Database không ghi được thông báo nào */
  const unsaved = () => {
    const fail = () => Promise.reject(new Error("save failed for Lan"));
    return new Proxy(db, {
      get: (target, property) =>
        property === "notification" ? { upsert: fail, createMany: fail, updateMany: fail } : Reflect.get(target, property),
    });
  };

  test("a notification that could not be saved is still pushed", async (t) => {
    const { id, organizerId, an } = await responseSetup();
    const warnings = t.mock.method(console, "warn", () => {});
    const pushed: unknown[] = [];
    const notices = [invited(organizerId)];
    await notifyMeeting(id, notices, unsaved(), (...args) => void pushed.push(args));
    assert.deepEqual(pushed, [[id, notices]]);

    const meeting = { id, title: "Kickoff", organizerId };
    const [declined, ...rest] = await saveMeetingResponse(unsaved(), meeting, an, "DECLINED");
    assert.equal(rest.length, 0);
    assert.equal(declined.message, "An từ chối tham dự cuộc họp “Kickoff”");
    assert.deepEqual(await saveMeetingResponse(unsaved(), meeting, an, "ACCEPTED"), []);

    assert.deepEqual(warnings.mock.calls.map((call) => call.arguments), Array(3).fill(["A meeting notification could not be saved."]));
    await assert.rejects(saveMeetingNotices(unsaved(), id, notices), /save failed/);
  });

  test("a cancelled series leaves one unread item per person", async () => {
    const now = new Date();
    const [organizerId, userId, outsiderId] = [await createUser(), await createUser(), await createUser()];
    const ids: string[] = [];
    for (let day = 1; day <= 4; day++) {
      const startAt = new Date(now.getTime() + day * 24 * hour);
      const { id } = await db.meeting.create({
        data: { title: "Họp tuần", organizerId, startAt, endAt: new Date(startAt.getTime() + hour), attendees: { create: { userId } } },
      });
      await saveMeetingNotices(db, id, [
        { userId, type: "MEETING_UPDATED", message: "Đổi giờ" },
        { userId: organizerId, type: "MEETING_RESPONSE", message: "An từ chối" },
        { userId: outsiderId, type: "MEETING_CANCELLED", message: "Bạn không còn trong danh sách tham dự" },
      ]);
      ids.push(id);
    }
    const [first, second, third, kept] = ids;
    await db.meeting.updateMany({ where: { id: { in: [first, second, third] } }, data: { status: "CANCELLED", cancelledAt: now } });
    await saveMeetingNotices(db, first, [organizerId, userId].map((person) => ({ userId: person, type: "MEETING_CANCELLED", message: "Hủy 3 buổi" })));
    await readCancelledSessions(db, [second, third], [organizerId, userId]);

    for (const person of [organizerId, userId]) {
      const unread = await db.notification.findMany({ where: { userId: person, read: false }, select: { meetingId: true } });
      assert.deepEqual(unread.map((row) => row.meetingId).sort(), [first, kept].sort());
      const items = (await loadMeetingInbox(db, person, "all")).filter((item) => item.meetingId !== kept);
      assert.equal(items.length, 3);
      assert.equal(meetingInboxSummary(items, now), "1 đã hủy");
    }
    // Người đã bị bỏ khỏi các buổi không nhận tin hủy, nên tin của họ giữ nguyên.
    assert.equal(await unreadCount(outsiderId), 4);
  });

  test("an organizer answering their own meeting notifies nobody", async () => {
    const { id, organizerId, respond } = await responseSetup();
    for (const response of ["ACCEPTED", "DECLINED"] as const) {
      assert.deepEqual(await respond({ id: organizerId, name: "Lan" }, response), []);
    }
    assert.equal(await db.notification.count({ where: { meetingId: id } }), 0);
  });

  test("the migration marks only meetings that were emailed", async () => {
    const sql = await readFile(new URL("../prisma/migrations/20261224090000_meeting_notice_state/migration.sql", import.meta.url), "utf8");
    const updates = sql.replace(/^--.*$/gm, "").split(";").map((statement) => statement.trim()).filter((statement) => statement.startsWith("UPDATE"));
    assert.equal(updates.length, 3);
    const organizerId = await createUser();
    const userId = await createUser();
    const rollback = new Error("rollback");
    // UPDATE chạy trên cả bảng nên mọi thứ nằm trong một transaction luôn được huỷ.
    await assert.rejects(db.$transaction(async (tx) => {
      const createdAt = new Date("2026-11-01T02:00:00Z");
      const create = async (startsIn: number, over: { seriesId?: string; sequence?: number } = {}) => {
        const startAt = new Date(Date.now() + startsIn * hour);
        const data = { title: "Backfill", organizerId, startAt, endAt: new Date(startAt.getTime() + hour), createdAt, ...over };
        return (await tx.meeting.create({ data: { ...data, attendees: { create: { userId } } } })).id;
      };
      const seriesId = randomUUID();
      const started = await create(-1);
      const single = await create(1);
      const third = await create(72, { seriesId, sequence: 1 });
      const second = await create(48, { seriesId });
      const first = await create(24, { seriesId });
      // Giờ lưu theo UTC: kết quả không được phụ thuộc múi giờ của phiên chạy migration.
      await tx.$executeRaw`SET LOCAL TIME ZONE 'Asia/Ho_Chi_Minh'`;
      for (const statement of updates) await tx.$executeRawUnsafe(statement);

      const emailed = { [started]: createdAt, [single]: createdAt, [first]: createdAt, [second]: null, [third]: createdAt };
      const meetings = await tx.meeting.findMany({ where: { organizerId }, include: { attendees: true } });
      assert.equal(meetings.length, 5);
      for (const meeting of meetings) {
        assert.deepEqual(meeting.calendarEmailedAt, emailed[meeting.id]);
        assert.deepEqual(meeting.attendees.map((attendee) => attendee.calendarEmailedAt), [emailed[meeting.id]]);
        if (meeting.id !== started) assert.equal(meeting.startPromptedAt, null);
        else assert.ok(Math.abs(meeting.startPromptedAt!.getTime() - Date.now()) < 60_000);
      }
      throw rollback;
    }), rollback);
    assert.equal(await db.meeting.count({ where: { organizerId } }), 0);
  });

  describe("calendar mail", () => {
    // Máy chủ không kết nối được: test lỡ quên truyền deliver cũng không gửi thư thật.
    const smtp = { SMTP_USER: "lich@creativestation.test", SMTP_APP_PASSWORD: "made-up", SMTP_HOST: "127.0.0.1", SMTP_PORT: "1" };
    const previous = Object.keys(smtp).map((name) => [name, process.env[name]] as const);
    before(() => void Object.assign(process.env, smtp));
    after(() => {
      for (const [name, value] of previous) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    });

    /** Thay cho SMTP: ghi lại thư, trả lỗi khi `fails` nói vậy */
    function mailbox(fails: (message: EmailMessage) => boolean = () => false) {
      const sent: EmailMessage[] = [];
      const deliver = async (message: EmailMessage): Promise<EmailResult> => {
        sent.push(message);
        return fails(message) ? { ok: false, error: "Lỗi giả" } : { ok: true };
      };
      return { sent, deliver };
    }

    async function mailSetup(attendees: number) {
      const id = await createMeeting();
      const people = [];
      for (let i = 0; i < attendees; i++) {
        const userId = await createUser();
        await db.meetingAttendee.create({ data: { meetingId: id, userId } });
        const { name, email } = await db.user.findUniqueOrThrow({ where: { id: userId } });
        people.push({ userId, name, email });
      }
      const { organizer } = await db.meeting.findUniqueOrThrow({ where: { id }, select: { organizer: true } });
      const mailed = async () => {
        const meeting = await db.meeting.findUniqueOrThrow({ where: { id }, include: { attendees: true } });
        return [
          ...(meeting.calendarEmailedAt ? [meeting.organizerId] : []),
          ...meeting.attendees.filter((attendee) => attendee.calendarEmailedAt).map((attendee) => attendee.userId),
        ].sort();
      };
      return { id, organizer, people, mailed, root: `<meeting-${id}@creativestation.test>` };
    }

    test("a sent invitation marks only its recipients", async () => {
      const { id, people: [, c], mailed, root } = await mailSetup(2);
      const invite: MeetingMail = { meetingId: id, kind: "INVITED", recipients: [c] };
      const failing = mailbox(() => true);
      assert.equal((await sendMeetingEmail(invite, failing.deliver, db)).ok, false);
      assert.deepEqual(await mailed(), []);

      const { sent, deliver } = mailbox();
      assert.deepEqual(await sendMeetingEmail(invite, deliver, db), { ok: true });
      assert.deepEqual(sent[0].to, [c.email]);
      assert.equal(sent[0].subject, "Lịch họp: Meeting notice test");
      assert.equal(sent[0].messageId, root);
      assert.deepEqual(await mailed(), [c.userId]);
    });

    test("without recipients everyone active is mailed, an empty list mails nobody", async () => {
      const { id, organizer, people: [a, b], mailed } = await mailSetup(2);
      await db.user.update({ where: { id: b.userId }, data: { isActive: false } });
      const { sent, deliver } = mailbox();
      assert.deepEqual(await sendMeetingEmail({ meetingId: id, kind: "INVITED", recipients: [] }, deliver, db), { ok: true });
      assert.equal(sent.length, 0);
      await sendMeetingEmail({ meetingId: id, kind: "INVITED" }, deliver, db);
      assert.deepEqual(sent[0].to, [organizer.email, a.email]);
      assert.deepEqual(await mailed(), [organizer.id, a.userId].sort());
    });

    test("mails of one action go out in order and a failure does not stop the next", async () => {
      const { id, organizer, people: [a, b], mailed, root } = await mailSetup(2);
      await db.meeting.update({ where: { id }, data: { sequence: 1 } });
      const recipients = [{ userId: organizer.id, name: organizer.name, email: organizer.email }];
      let sending = false;
      const { sent, deliver } = mailbox((message) => message.to[0] === a.email);
      await sendMeetingEmails([
        { meetingId: id, kind: "UPDATED", recipients },
        { meetingId: id, kind: "INVITED", recipients: [a] },
        { meetingId: id, kind: "INVITED", recipients: [b] },
      ], async (message) => {
        assert.equal(sending, false);
        sending = true;
        await new Promise((resolve) => setTimeout(resolve, 10));
        sending = false;
        return deliver(message);
      }, db);
      assert.deepEqual(sent.map((message) => message.to), [[organizer.email], [a.email], [b.email]]);
      assert.deepEqual(sent.map((message) => message.messageId), [undefined, undefined, undefined]);
      assert.deepEqual(sent.map((message) => message.inReplyTo), [root, root, root]);
      assert.deepEqual(await mailed(), [organizer.id, b.userId].sort());
    });

    test("only the creation invitation carries the root Message-ID", async () => {
      const { id, people: [c], mailed, root } = await mailSetup(1);
      const { sent, deliver } = mailbox();
      const bump = () => db.meeting.update({ where: { id }, data: { sequence: { increment: 1 } } });
      // Buổi sau của chuỗi chưa ai có thư: thêm c, bỏ c rồi thêm lại. Trùng Message-ID thì Gmail giấu thư sau.
      await bump();
      await sendMeetingEmail({ meetingId: id, kind: "INVITED", recipients: [c] }, deliver, db);
      await db.meetingAttendee.deleteMany({ where: { meetingId: id } });
      await bump();
      await sendMeetingEmail({ meetingId: id, kind: "REMOVED", recipients: [c] }, deliver, db);
      assert.deepEqual(await mailed(), []);
      await db.meetingAttendee.create({ data: { meetingId: id, userId: c.userId } });
      await bump();
      await sendMeetingEmail({ meetingId: id, kind: "INVITED", recipients: [c] }, deliver, db);
      assert.deepEqual(sent.map((message) => message.calendar?.method), ["REQUEST", "CANCEL", "REQUEST"]);
      assert.deepEqual(sent.map((message) => message.messageId), [undefined, undefined, undefined]);
      assert.deepEqual(sent.map((message) => message.inReplyTo), [root, root, root]);

      const created = await mailSetup(1);
      sent.length = 0;
      await sendMeetingEmail({ meetingId: created.id, kind: "INVITED" }, deliver, db);
      assert.equal(sent[0].messageId, created.root);
      assert.equal(sent[0].inReplyTo, undefined);
    });

    test("a partial rejection marks everyone except the refused addresses", async (t) => {
      const { id, organizer, people: [a, b], mailed } = await mailSetup(2);
      const warnings = t.mock.method(console, "warn", () => {});
      const refused: EmailResult = { ok: false, error: "Lỗi giả", rejected: [a.email.toUpperCase()] };
      const invite: MeetingMail = { meetingId: id, kind: "INVITED" };
      assert.deepEqual(await sendMeetingEmail(invite, async () => refused, db), refused);
      assert.deepEqual(await mailed(), [organizer.id, b.userId].sort());
      await sendMeetingEmails([invite], async () => refused, db);
      assert.equal(warnings.mock.callCount(), 1);
    });

    const cancel = (id: string) => db.meeting.update({ where: { id }, data: { status: "CANCELLED", sequence: { increment: 1 } } });

    test("an invitation or update after the cancellation is not sent", async () => {
      const { id, people, mailed } = await mailSetup(1);
      const { sent, deliver } = mailbox();
      await cancel(id);
      await sendCancellationEmails([id], deliver, db);
      assert.deepEqual(await sendMeetingEmail({ meetingId: id, kind: "INVITED" }, deliver, db), { ok: true });
      assert.deepEqual(await sendMeetingEmail({ meetingId: id, kind: "UPDATED", recipients: people }, deliver, db), { ok: true });
      assert.equal(sent.length, 0);
      assert.deepEqual(await mailed(), []);
    });

    test("a cancellation while the invitation is being sent still reaches the invited", async () => {
      const { id, organizer, people: [a, b] } = await mailSetup(2);
      const { sent, deliver } = mailbox();
      const recipients = [{ userId: organizer.id, name: organizer.name, email: organizer.email }, a];
      const slow = async (message: EmailMessage) => {
        const result = await deliver(message);
        if (message.calendar?.method === "REQUEST") {
          await cancel(id);
          await sendCancellationEmails([id], deliver, db); // chưa ai được đánh dấu nên không gửi được cho ai
        }
        return result;
      };
      assert.deepEqual(await sendMeetingEmail({ meetingId: id, kind: "INVITED", recipients }, slow, db), { ok: true });
      assert.deepEqual(sent.map((message) => message.calendar?.method), ["REQUEST", "CANCEL"]);
      assert.deepEqual(sent.map((message) => message.to), [[organizer.email, a.email], [organizer.email, a.email]]);
      assert.ok(!sent.some((message) => message.to.includes(b.email)));
    });

    test("a person removed before the mail goes out gets no late update", async () => {
      const { id, people: [a, b], mailed } = await mailSetup(2);
      const { sent, deliver } = mailbox();
      await db.meetingAttendee.deleteMany({ where: { meetingId: id, userId: b.userId } });
      await sendMeetingEmail({ meetingId: id, kind: "UPDATED", recipients: [a, b] }, deliver, db);
      assert.deepEqual(await sendMeetingEmail({ meetingId: id, kind: "INVITED", recipients: [b] }, deliver, db), { ok: true });
      assert.deepEqual(sent.map((message) => message.to), [[a.email]]);
      assert.deepEqual(await mailed(), [a.userId]);
    });

    test("cancelling several meetings mails each one that was mailed before", async () => {
      const first = await mailSetup(1);
      const never = await mailSetup(1);
      const third = await mailSetup(2);
      const { sent, deliver } = mailbox((message) => message.calendar?.method === "CANCEL" && message.to[0] === first.organizer.email);
      await sendMeetingEmail({ meetingId: first.id, kind: "INVITED" }, deliver, db);
      await sendMeetingEmail({ meetingId: third.id, kind: "INVITED", recipients: [third.people[1]] }, deliver, db);
      const before = await third.mailed();
      sent.length = 0;
      await sendCancellationEmails([first.id, never.id, third.id], deliver, db);
      assert.deepEqual(sent.map((message) => message.to), [[first.organizer.email, first.people[0].email], [third.people[1].email]]);
      assert.deepEqual(sent.map((message) => message.inReplyTo), [first.root, third.root]);
      assert.deepEqual(await third.mailed(), before);
    });
  });
});

test("pushes are grouped by type and message, one per person", () => {
  assert.deepEqual(
    groupPushes([
      { userId: "a", type: "MEETING_INVITED", message: "Mời" },
      { userId: "b", type: "MEETING_INVITED", message: "Mời" },
      { userId: "a", type: "MEETING_UPDATED", message: "Đổi" },
      { userId: "c", type: "MEETING_INVITED", message: "Mời ghi biên bản" },
      { userId: "d", type: "MEETING_UPDATED", message: "Mời" },
    ]),
    [
      { userIds: ["a", "b"], type: "MEETING_INVITED", message: "Mời" },
      { userIds: ["c"], type: "MEETING_INVITED", message: "Mời ghi biên bản" },
      { userIds: ["d"], type: "MEETING_UPDATED", message: "Mời" },
    ]
  );
});
