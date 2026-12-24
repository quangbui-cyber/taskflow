import assert from "node:assert/strict";
import { test } from "node:test";
import { cancelEmailRecipients, meetingMailThread, updateMeetingEmails } from "../lib/meetingMail";

const sentAt = new Date("2026-12-01T01:00:00Z");
const person = (id: string, isActive = true) => ({ id, name: id.toUpperCase(), email: `${id}@creativestation.test`, isActive });
const recipient = (id: string) => ({ userId: id, name: id.toUpperCase(), email: `${id}@creativestation.test` });
const attendee = (id: string, over: { emailed?: boolean; response?: string; isActive?: boolean } = {}) => ({
  response: over.response ?? "PENDING",
  calendarEmailedAt: over.emailed ? sentAt : null,
  user: person(id, over.isActive),
});

test("calendar mails of one meeting share a thread", () => {
  const input = { meetingId: "m1", title: "Kickoff", sender: "lich@creativestation.test" };
  const messageId = "<meeting-m1@creativestation.test>";
  assert.deepEqual(meetingMailThread({ ...input, firstMail: true }), { subject: "Lịch họp: Kickoff", messageId });
  assert.deepEqual(meetingMailThread({ ...input, firstMail: false }), { subject: "Lịch họp: Kickoff", inReplyTo: messageId });
});

test("a cancellation goes to exactly the people who were mailed", () => {
  const organizer = person("lan");
  assert.deepEqual(cancelEmailRecipients({ calendarEmailedAt: null, organizer, attendees: [attendee("a"), attendee("b")] }), []);
  assert.deepEqual(
    cancelEmailRecipients({ calendarEmailedAt: null, organizer, attendees: [attendee("a"), attendee("c", { emailed: true })] }),
    [recipient("c")]
  );
  assert.deepEqual(
    cancelEmailRecipients({ calendarEmailedAt: sentAt, organizer, attendees: [attendee("a", { emailed: true, response: "DECLINED" })] }),
    [recipient("lan"), recipient("a")]
  );
  assert.deepEqual(
    cancelEmailRecipients({
      calendarEmailedAt: sentAt,
      organizer: person("lan", false),
      attendees: [attendee("a", { emailed: true, isActive: false })],
    }),
    []
  );
});

test("an update mails only the people it concerns", () => {
  const base = { meetingId: "m1", organizer: person("lan"), added: [], removed: [], kept: [] };
  const quiet = { any: true, time: false, place: false };
  assert.deepEqual(updateMeetingEmails({ ...base, changes: quiet, kept: [attendee("a", { emailed: true })] }), []);
  assert.deepEqual(
    updateMeetingEmails({
      ...base,
      changes: { any: true, time: false, place: true },
      added: [person("c")],
      removed: [attendee("d", { emailed: true }), attendee("e"), attendee("f", { emailed: true, isActive: false })],
      kept: [attendee("a"), attendee("b", { response: "DECLINED" }), attendee("g", { isActive: false })],
    }),
    [
      { meetingId: "m1", kind: "UPDATED", recipients: [recipient("lan"), recipient("a")] },
      { meetingId: "m1", kind: "INVITED", recipients: [recipient("c")] },
      { meetingId: "m1", kind: "REMOVED", recipients: [recipient("d")] },
    ]
  );
});
