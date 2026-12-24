import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { PrismaClient } from "@prisma/client";
import type { MeetingNotice } from "../lib/meetingNotices";
import { ensureQuietMeetingItem, groupPushes, meetingThreadKey, notifyMeeting, saveMeetingNotices } from "../lib/meetingNotify";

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
