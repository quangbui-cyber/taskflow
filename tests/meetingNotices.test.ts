import assert from "node:assert/strict";
import test from "node:test";
import {
  invitationNotices,
  meetingChanges,
  updateEmailAudience,
  updateNotices,
  type MeetingSnapshot,
} from "../lib/meetingNotices";

const meeting: MeetingSnapshot = {
  title: "Kickoff",
  description: null,
  startAt: new Date("2026-10-12T02:00:00Z"),
  endAt: new Date("2026-10-12T03:00:00Z"),
  roomId: "room-1",
  meetingUrl: null,
  recorderId: null,
  attendeeIds: ["a", "b"],
};

const quiet = { any: true, time: false, place: false };
const moved = { any: true, time: true, place: false };
const relocated = { any: true, time: false, place: true };

const update = (overrides: Partial<Parameters<typeof updateNotices>[0]>) =>
  updateNotices({
    actorId: "lan",
    actorName: "Lan",
    title: "Kickoff",
    when: "10:00",
    organizerId: "lan",
    changes: quiet,
    added: [],
    removed: [],
    kept: [],
    newRecorderId: null,
    ...overrides,
  });

const audience = (overrides: Partial<Parameters<typeof updateEmailAudience>[0]>) =>
  updateEmailAudience({
    organizerId: "lan",
    changes: quiet,
    added: [],
    removed: [],
    kept: [],
    ...overrides,
  });

const kept = [
  { userId: "a", response: "ACCEPTED" },
  { userId: "b", response: "DECLINED" },
];

const ids = (notices: { userId: string }[]) => notices.map((notice) => notice.userId).sort();

test("saving an unchanged meeting changes nothing", () => {
  const unchanged = { any: false, time: false, place: false };
  assert.deepEqual(meetingChanges(meeting, { ...meeting }), unchanged);
  assert.deepEqual(
    meetingChanges(meeting, {
      ...meeting,
      startAt: new Date(meeting.startAt),
      attendeeIds: ["b", "a"],
    }),
    unchanged
  );
});

test("title or description edits are quiet", () => {
  for (const edit of [{ title: "Kickoff 2" }, { description: "Nội dung" }]) {
    assert.deepEqual(meetingChanges(meeting, { ...meeting, ...edit }), quiet);
  }
  assert.deepEqual(update({ actorId: "admin", kept }), []);
  assert.deepEqual(audience({ kept }), { updated: [], invited: [], removed: [] });
});

test("recorder or attendee edits are changes without touching time or place", () => {
  for (const edit of [{ recorderId: "a" }, { attendeeIds: ["a", "c"] }, { attendeeIds: ["a"] }]) {
    assert.deepEqual(meetingChanges(meeting, { ...meeting, ...edit }), quiet);
  }
});

test("start or end counts as time", () => {
  const later = new Date("2026-10-12T04:00:00Z");
  for (const edit of [{ startAt: later }, { endAt: later }]) {
    assert.deepEqual(meetingChanges(meeting, { ...meeting, ...edit }), moved);
  }
});

test("room or link counts as place", () => {
  for (const edit of [{ roomId: "room-2" }, { meetingUrl: "https://meet.example.com/x" }]) {
    assert.deepEqual(meetingChanges(meeting, { ...meeting, ...edit }), relocated);
  }
});

test("an invited recorder gets one notice with both roles", () => {
  const notices = invitationNotices({
    actorId: "lan",
    actorName: "Lan",
    title: "Kickoff",
    detail: "lúc 9:00",
    attendeeIds: ["a", "b"],
    recorderId: "a",
  });
  assert.deepEqual(notices, [
    {
      userId: "a",
      type: "MEETING_INVITED",
      message: "Lan mời bạn họp “Kickoff” lúc 9:00 và giao bạn ghi biên bản",
    },
    { userId: "b", type: "MEETING_INVITED", message: "Lan mời bạn họp “Kickoff” lúc 9:00" },
  ]);
});

test("the actor is never notified", () => {
  const invited = invitationNotices({
    actorId: "lan",
    actorName: "Lan",
    title: "Kickoff",
    detail: "lúc 9:00",
    attendeeIds: ["lan"],
    recorderId: "lan",
  });
  assert.deepEqual(invited, []);
  assert.deepEqual(
    update({
      changes: moved,
      added: ["lan"],
      removed: ["lan"],
      kept: [{ userId: "lan", response: "ACCEPTED" }],
      newRecorderId: "lan",
    }),
    []
  );
});

test("a place change skips people who declined, a time change asks them again", () => {
  assert.deepEqual(ids(update({ changes: relocated, kept })), ["a"]);
  assert.deepEqual(ids(update({ changes: moved, kept })), ["a", "b"]);
  assert.deepEqual(audience({ changes: relocated, kept }).updated, ["lan", "a"]);
  assert.deepEqual(audience({ changes: moved, kept }).updated, ["lan", "a", "b"]);
});

test("one notice per person in a combined edit", () => {
  const notices = update({
    changes: moved,
    added: ["c"],
    removed: ["d"],
    kept,
    newRecorderId: "c",
  });
  assert.deepEqual(ids(notices), ["a", "b", "c", "d"]);
  assert.deepEqual(
    notices.find((notice) => notice.userId === "c"),
    {
      userId: "c",
      type: "MEETING_INVITED",
      message: "Lan mời bạn họp “Kickoff” lúc 10:00 và giao bạn ghi biên bản",
    }
  );
  assert.deepEqual(
    notices.find((notice) => notice.userId === "d"),
    {
      userId: "d",
      type: "MEETING_CANCELLED",
      message: "Bạn không còn trong danh sách tham dự cuộc họp “Kickoff”",
    }
  );
});

test("a new recorder among existing attendees is told once", () => {
  const roleOnly = {
    userId: "a",
    type: "MEETING_UPDATED",
    message: "Lan giao bạn ghi biên bản cuộc họp “Kickoff”",
  };
  assert.deepEqual(update({ kept, newRecorderId: "a" }), [roleOnly]);
  for (const changes of [moved, relocated]) {
    assert.deepEqual(
      update({ changes, kept, newRecorderId: "a" }).filter((notice) => notice.userId === "a"),
      [
        {
          userId: "a",
          type: "MEETING_UPDATED",
          message: "Lan đã đổi lịch họp “Kickoff”: 10:00 và giao bạn ghi biên bản",
        },
      ]
    );
  }
  // Người đã từ chối không nhận lịch mới khi chỉ đổi địa điểm, nhưng vẫn phải biết mình ghi biên bản.
  assert.deepEqual(
    update({ changes: relocated, kept, newRecorderId: "b" }).find((notice) => notice.userId === "b"),
    { ...roleOnly, userId: "b" }
  );
});

test("an admin edit tells the organizer", () => {
  const notices = update({ actorId: "admin", actorName: "Admin", changes: moved });
  assert.deepEqual(notices, [
    { userId: "lan", type: "MEETING_UPDATED", message: "Admin đã đổi lịch họp “Kickoff”: 10:00" },
  ]);
});

test("adding a person emails only that person", () => {
  assert.deepEqual(audience({ added: ["c"], kept }), { updated: [], invited: ["c"], removed: [] });
});

test("removal email needs an earlier invitation email", () => {
  const removed = [
    { userId: "c", emailed: true },
    { userId: "d", emailed: false },
  ];
  assert.deepEqual(audience({ removed }).removed, ["c"]);
});
