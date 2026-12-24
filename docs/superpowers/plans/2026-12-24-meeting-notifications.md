# Gom thông báo họp - Implementation Plan (đợt một)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Mỗi cuộc họp chỉ chiếm một mục trong hộp thư của mỗi người, họp nằm trong một khối thu gọn, email lịch chỉ đi khi lịch thật sự đổi.

**Architecture:** Mục họp dùng `Notification.dedupeKey` dạng `meeting-thread:<meetingId>:<userId>` và được upsert thay vì tạo mới. Giờ họp và số phản hồi đọc trực tiếp từ `Meeting` khi mở trang, không lưu trong câu thông báo. Quy tắc ai nhận gì là hàm thuần trong `lib/meetingNotices.ts`, server action chỉ gọi hàm rồi lưu.

**Tech Stack:** Next.js 16.5.3, React 19, Prisma 6 / PostgreSQL, node:test qua tsx, nodemailer.

**Spec:** `docs/superpowers/specs/2026-12-24-notification-preferences-design.md`, mục "Họp trong hộp thư", "Email lịch họp", dòng "Mời họp người kiêm ghi biên bản", tiêu chí 14 đến 18.

## Phạm vi

Đợt này không làm: trang cài đặt, bảng lưu lượt gửi, giờ yên lặng, email bù, tóm tắt công việc, thay đổi push cho công việc. Quy tắc theo công tắc email của từng người thuộc đợt sau.

Tạm thời cho đến khi có tóm tắt sáng: nhắc họp gộp thành một mục mỗi người mỗi ngày thay vì một mục mỗi cuộc họp. Mục này nằm trong khối Lịch họp, tự đọc sang ngày hôm sau, và không tính vào tiêu chí 14.

Bản thiết kế ghi họp cũ coi như đã gửi thư mời. Kế hoạch này làm chính xác hơn: chỉ các buổi code cũ thật sự đã gửi email, nếu không tiêu chí 16 sẽ sai với chuỗi đang chạy.

## Global Constraints

- Google Chat giữ nguyên hoàn toàn.
- Lệnh chạy bằng Git Bash. Worktree chưa có `node_modules`, chạy `npm ci` trước Task 1.
- Migration chỉ thêm cột, không xóa. Migration tự chạy khi deploy production.
- Không đổi chữ ký `notify` và `deliverPush`. Phase 18 đang sửa hai hàm này, và cũng sửa `app/actions/meetings.ts`, `NotificationList.tsx`, `Sidebar.tsx` nên nhánh đó sẽ phải merge lại.
- Email biên bản, nghỉ phép, duyệt IC, sinh nhật giữ nguyên.
- Mục họp cũ (dedupeKey null) giữ nguyên trong database, chỉ được gom khi hiển thị và khi đếm.
- Chuông, trang chủ và tab Chưa đọc dùng chung một hàm đếm, phạm vi 7 ngày.
- Giao diện theo `docs/DESIGN_GUIDELINES.md`: không chữ giải thích dưới nút, dùng tốt ở 375px và bằng bàn phím.
- Đọc hướng dẫn liên quan trong `node_modules/next/dist/docs/` trước khi sửa trang hoặc server action.
- Test chạy với `TZ=Asia/Ho_Chi_Minh`. Integration test chỉ chạy trên 127.0.0.1 qua `TASKFLOW_TEST_DATABASE_URL`, tên database bắt đầu bằng `taskflow_meeting_notice_test`.

## Review Focus

- Người đã bị bỏ khỏi cuộc họp mở mục cũ: chỉ thấy câu thông báo, không thấy giờ, phòng hay số phản hồi mới (Task 3).
- Hai thao tác cùng lúc trên một cuộc họp: vẫn một mục mỗi người, không lỗi trùng khóa (Task 2).
- Cuộc họp có cả mục cũ lẫn mục mới chưa đọc: đếm là một, mở một lần là đọc hết (Task 3).
- Lời mời đã trả lời ở trang Lịch họp: mục trong hộp thư không còn báo chờ trả lời (Task 3, Task 4).
- Biên bản được chia sẻ sau khi họp đã qua nhiều ngày: không bị tự đánh dấu đã đọc (Task 5).

## File Structure

| File | Vai trò |
|---|---|
| `lib/meetingNotices.ts` (mới) | Hàm thuần: phát hiện thay đổi, ai nhận câu gì, ai nhận email |
| `lib/meetingNotify.ts` (mới) | Lưu mục họp theo khóa, rồi gửi push |
| `lib/notificationInbox.ts` (mới) | Đếm chưa đọc, gom mục họp, dữ liệu khối Lịch họp |
| `components/MeetingInboxBlock.tsx` (mới) | Khối Lịch họp thu gọn |
| `prisma/schema.prisma`, migration mới | `Meeting.calendarEmailedAt` (người tổ chức), `MeetingAttendee.calendarEmailedAt` (từng người dự), `Meeting.startPromptedAt` |
| `app/actions/meetings.ts`, `app/actions/meetingRecaps.ts`, `lib/meetingRecapJob.ts`, `lib/meetingStartPrompts.ts` | Chuyển sang `notifyMeeting` |
| `lib/meetingMail.ts` | Tiêu đề chung, luồng thư, đánh dấu đã gửi |
| `app/api/cron/daily-digest/route.ts` | Gộp nhắc họp, tự đọc họp đã qua |
| `app/notifications/page.tsx`, `components/NotificationList.tsx`, `app/actions/notifications.ts`, `components/Sidebar.tsx`, `app/page.tsx` | Hiển thị và đếm |

---

### Task 1: Quy tắc thay đổi và người nhận

**Files:**
- Create: `lib/meetingNotices.ts`
- Test: `tests/meetingNotices.test.ts`

**Interfaces:**
- Produces:

```ts
export type MeetingNoticeType =
  | "MEETING_INVITED" | "MEETING_UPDATED" | "MEETING_CANCELLED" | "MEETING_RESPONSE"
  | "MEETING_RECAP_PROMPT" | "MEETING_RECAP_READY" | "MEETING_RECAP_FAILED" | "MEETING_RECAP_SHARED";
export type MeetingNotice = { userId: string; type: MeetingNoticeType; message: string };
export type MeetingSnapshot = {
  title: string; description: string | null; startAt: Date; endAt: Date;
  roomId: string | null; meetingUrl: string | null; recorderId: string | null; attendeeIds: string[];
};
export type MeetingChanges = { any: boolean; time: boolean; place: boolean };
export function meetingChanges(before: MeetingSnapshot, after: MeetingSnapshot): MeetingChanges;
export function invitationNotices(input: {
  actorId: string; actorName: string; title: string; detail: string;
  attendeeIds: string[]; recorderId: string | null;
}): MeetingNotice[];
export function updateNotices(input: {
  actorId: string; actorName: string; title: string; when: string; organizerId: string;
  changes: MeetingChanges; added: string[]; removed: string[];
  kept: { userId: string; response: string }[]; newRecorderId: string | null;
}): MeetingNotice[];
export function updateEmailAudience(input: {
  organizerId: string; changes: MeetingChanges; added: string[];
  removed: { userId: string; emailed: boolean }[]; kept: { userId: string; response: string }[];
}): { updated: string[]; invited: string[]; removed: string[] };
```

- [ ] **Step 1: Viết test**

| Tên test | Khẳng định |
|---|---|
| `saving an unchanged meeting changes nothing` | `meetingChanges(m, {...m})` bằng `{ any: false, time: false, place: false }`. Đảo thứ tự `attendeeIds` vẫn `any: false` |
| `title or description edits are quiet` | `any: true`, `time` và `place` false, `updateNotices` trả `[]`, `updateEmailAudience` trả ba mảng rỗng |
| `room or link counts as place` | đổi `roomId` hoặc `meetingUrl` thì `place: true` |
| `an invited recorder gets one notice with both roles` | `invitationNotices` với `attendeeIds: ["a","b"]`, `recorderId: "a"` trả đúng 2 mục. Mục của a là `Lan mời bạn họp “Kickoff” lúc 9:00 và giao bạn ghi biên bản`, của b là `Lan mời bạn họp “Kickoff” lúc 9:00`, với `detail: "lúc 9:00"` |
| `the actor is never notified` | actor có trong mọi danh sách thì không có mục nào cho actor |
| `a place change skips people who declined, a time change asks them again` | kept b DECLINED: `place` không có b, `time` có b. Áp dụng cho cả `updateNotices` và `updateEmailAudience().updated` |
| `one notice per person in a combined edit` | đổi giờ, thêm c kiêm ghi biên bản, bỏ d: mỗi userId xuất hiện một lần, c là MEETING_INVITED, d là MEETING_CANCELLED |
| `a new recorder among existing attendees is told once` | không đổi giờ: a nhận `Lan giao bạn ghi biên bản cuộc họp “Kickoff”`. Có đổi giờ: một mục, có cả giờ mới và phần ghi biên bản |
| `an admin edit tells the organizer` | actor khác organizer và `time: true` thì organizer có mục MEETING_UPDATED |
| `adding a person emails only that person` | `updated: []`, `invited: ["c"]` |
| `removal email needs an earlier invitation email` | bỏ c đã có thư mời và d chưa có: `removed: ["c"]` |

- [ ] **Step 2: Chạy, xác nhận fail**

Run: `TZ=Asia/Ho_Chi_Minh node --import tsx --test tests/meetingNotices.test.ts`
Expected: FAIL, không tìm thấy module.

- [ ] **Step 3: Viết `lib/meetingNotices.ts`** theo chữ ký trên. Câu còn lại: đổi lịch `${actorName} đã đổi lịch họp “${title}”: ${when}`, bị bỏ `Bạn không còn trong danh sách tham dự cuộc họp “${title}”`. Email `updated` gồm organizer và kept đủ điều kiện khi `time` hoặc `place`.

- [ ] **Step 4: Chạy lại, xác nhận pass**

- [ ] **Step 5: Commit** `feat(meetings): decide who hears about a meeting change`

---

### Task 2: Một mục cho mỗi cuộc họp

**Files:**
- Create: `lib/meetingNotify.ts`
- Test: `tests/meetingNotifications.integration.test.ts`

**Interfaces:**
- Consumes: `MeetingNotice`, `MeetingNoticeType` từ Task 1.
- Produces:

```ts
export function meetingThreadKey(meetingId: string, userId: string): string; // "meeting-thread:<meetingId>:<userId>"
export async function saveMeetingNotices(
  db: PrismaClient, meetingId: string, notices: MeetingNotice[], now?: Date,
): Promise<void>;
export async function ensureQuietMeetingItem(
  db: PrismaClient, meetingId: string, notice: MeetingNotice, now?: Date,
): Promise<void>;
export async function notifyMeeting(meetingId: string, notices: MeetingNotice[]): Promise<void>;
```

- [ ] **Step 1: Viết integration test**, theo mẫu kiểm tra host và tự dọn dữ liệu trong `tests/recapWorkflow.integration.test.ts`

| Tên test | Khẳng định |
|---|---|
| `events on one meeting reuse one inbox item` | mời, đổi giờ, hủy cho cùng người: đúng 1 dòng, `type` là MEETING_CANCELLED, `message` là câu cuối |
| `a loud event returns a read item to unread and to the top` | dòng đã đọc, `createdAt` cũ: sau `saveMeetingNotices` thì `read` false và `createdAt` bằng `now` |
| `a quiet item is created read and never disturbs an existing one` | chưa có dòng: tạo với `read: true`. Đã có dòng chưa đọc: không đổi trường nào |
| `concurrent notices keep one item per person` | 10 lần `saveMeetingNotices` qua `Promise.all`: đúng 1 dòng, không lỗi |
| `different meetings and different people stay separate` | 2 họp x 2 người: 4 dòng |

- [ ] **Step 2: Chạy, xác nhận fail**

Run: `TZ=Asia/Ho_Chi_Minh TASKFLOW_TEST_DATABASE_URL=<local> node --import tsx --test tests/meetingNotifications.integration.test.ts`
Expected: FAIL, không tìm thấy module.

- [ ] **Step 3: Viết `lib/meetingNotify.ts`.** Upsert theo `dedupeKey` để PostgreSQL xử lý tranh chấp. `notifyMeeting` lưu xong thì gọi `deliverPush` cho từng mục trong `after`, lỗi push chỉ ghi cảnh báo như `lib/notify.ts`. `ensureQuietMeetingItem` không gửi push.

- [ ] **Step 4: Chạy lại, xác nhận pass** và không có test nào bị skip

- [ ] **Step 5: Commit** `feat(meetings): keep one inbox item per meeting`

---

### Task 3: Đếm chưa đọc và dữ liệu khối Lịch họp

**Files:**
- Create: `lib/notificationInbox.ts`
- Modify: `components/Sidebar.tsx:139`, `app/page.tsx:389`, `app/actions/notifications.ts`
- Test: `tests/notificationInbox.test.ts`, `tests/meetingNotifications.integration.test.ts`

**Interfaces:**
- Produces:

```ts
export const INBOX_DAYS = 7;
export type MeetingInboxItem = {
  notificationId: string; meetingId: string | null; type: string; message: string;
  read: boolean; createdAt: Date;
  live: null | {
    title: string; startAt: Date; endAt: Date; roomName: string | null; cancelled: boolean;
    isOrganizer: boolean; myResponse: string | null; // null khi không phải người dự
    accepted: number; declined: number; pending: number;
  };
};
export async function countUnread(db: PrismaClient, userId: string, now?: Date): Promise<number>;
export async function loadMeetingInbox(
  db: PrismaClient, userId: string, view: "all" | "unread" | "archive", now?: Date,
): Promise<MeetingInboxItem[]>;
export function awaitingReply(item: MeetingInboxItem, now: Date): boolean;
export function meetingInboxSummary(items: MeetingInboxItem[], now: Date): string;
export async function markMeetingRead(db: PrismaClient, userId: string, meetingId: string): Promise<void>;
export async function markInboxItemRead(db: PrismaClient, userId: string, notificationId: string): Promise<void>;
```

- [ ] **Step 1: Viết test**

| Tên test | Khẳng định |
|---|---|
| `the summary lists only what is new` | 2 lời mời chờ, 1 đổi giờ chưa đọc: `2 lời mời chờ trả lời, 1 đổi lịch`. Không có gì mới: chuỗi rỗng |
| `an answered, cancelled or finished meeting is not awaiting a reply` | `awaitingReply` false cho cả ba trường hợp và khi `live` null |
| `old and new items of one meeting count once` | 2 dòng dedupeKey null và 1 dòng mới, đều chưa đọc: `countUnread` tăng 1, `loadMeetingInbox` trả 1 mục có câu mới nhất |
| `reading one item reads the whole meeting` | sau `markInboxItemRead` cả 3 dòng đã đọc, dòng của người khác không đổi |
| `unread older than seven days is not counted` | dòng 8 ngày tuổi: `countUnread` là 0, chỉ có ở view `archive` |
| `a removed attendee sees only the message` | người không còn là organizer, attendee: `live` là null |
| `work and meetings add up` | 3 mục công việc và 2 cuộc họp chưa đọc: 5 |

- [ ] **Step 2: Chạy hai file, xác nhận fail**

- [ ] **Step 3: Viết `lib/notificationInbox.ts`.** Mục họp là `type` bắt đầu bằng `MEETING_`. Nhóm theo `meetingId`, không có thì theo `id`. Thứ tự các phần trong tóm tắt: `lời mời chờ trả lời`, `đổi lịch`, `đã hủy`, `từ chối`, `biên bản`, `nhắc họp`. Lời mời đang chờ không đếm thêm ở phần khác.

- [ ] **Step 4: Dùng `countUnread` ở Sidebar và trang chủ, `markInboxItemRead` trong `markNotificationRead`**

- [ ] **Step 5: Chạy lại, xác nhận pass. Commit** `feat(notifications): count each meeting once`

---

### Task 4: Chuyển thao tác họp sang quy tắc mới

**Files:**
- Modify: `app/actions/meetings.ts`, `app/actions/meetingRecaps.ts:171`, `lib/meetingRecapJob.ts:308-332`, `lib/meetingStartPrompts.ts`
- Modify: `prisma/schema.prisma`
- Create: `prisma/migrations/20261224090000_meeting_notice_state/migration.sql`
- Test: `tests/meetingNotifications.integration.test.ts`

**Interfaces:**
- Consumes: Task 1, Task 2, `markMeetingRead` từ Task 3.
- Produces: `Meeting.calendarEmailedAt: DateTime?`, `MeetingAttendee.calendarEmailedAt: DateTime?`, `Meeting.startPromptedAt: DateTime?`

- [ ] **Step 1: Migration.** Thêm ba cột nullable. Điền `calendarEmailedAt` ở cả hai bảng bằng `createdAt` của cuộc họp, cho họp không thuộc chuỗi, họp có `sequence > 0`, và buổi có `startAt` nhỏ nhất của mỗi `seriesId`. Đây là các cuộc họp đã từng có email theo code cũ. Điền `startPromptedAt = now()` cho họp có `startAt <= now()` để không nhắc ghi biên bản lần hai lúc phát hành.

- [ ] **Step 2: Viết test**

| Tên test | Khẳng định |
|---|---|
| `the start prompt goes out once and reuses the meeting item` | gọi `sendMeetingStartPrompts` hai lần liên tiếp và hai lần song song: tổng `prompted` là 1, người ghi biên bản có 1 dòng loại MEETING_RECAP_PROMPT |
| `an eight-person meeting leaves one item each` | chạy đủ chuỗi mời, 7 nhận lời, đổi giờ, 7 nhận lời lại, nhắc ghi, biên bản xong, chia sẻ bằng các hàm trong lib: mỗi người 1 dòng, tổng 8 |
| `the migration marks only meetings that were emailed` | chạy câu UPDATE của migration trên 1 họp lẻ, chuỗi 3 buổi, buổi 3 có `sequence: 1`: họp lẻ, buổi 1 và 3 cùng người dự của chúng có giá trị, buổi 2 null. Họp đã bắt đầu có `startPromptedAt`, họp tương lai null |

- [ ] **Step 3: Chạy, xác nhận fail**

- [ ] **Step 4: Sửa server action**
  - `createMeeting`: một lần `notifyMeeting(meetingId, invitationNotices(...))` thay hai lần `notify`.
  - `updateMeeting`: đọc thêm `title`, `description`, `meetingUrl`, `response`, `calendarEmailedAt`. `any` false thì trả `{ success: "Lịch họp không có thay đổi." }` trước transaction. Còn lại dùng `updateNotices` và `updateEmailAudience`.
  - `cancelMeeting`, `cancelMeetingSeries`: `notifyMeeting` với MEETING_CANCELLED, giữ câu và người nhận hiện tại.
  - `respondToMeeting`: nhận lời thì `ensureQuietMeetingItem` cho organizer, từ chối thì `notifyMeeting`. Cả hai gọi `markMeetingRead` cho chính người trả lời. Organizer tự trả lời thì không báo.
  - Biên bản: SHARED, READY, FAILED dùng `notifyMeeting`, giữ câu và người nhận hiện tại.
  - Nhắc ghi biên bản: giành quyền bằng `updateMany` với `startPromptedAt: null`, chỉ lượt cập nhật được 1 dòng mới gửi.

- [ ] **Step 5: Chạy** `npx prisma validate`, `npx tsc --noEmit`, integration test. Expected: pass.

- [ ] **Step 6: Commit** `feat(meetings): route meeting events through the single inbox item`

---

### Task 5: Cron nhắc họp và tự đọc họp đã qua

**Files:**
- Modify: `app/api/cron/daily-digest/route.ts:216-272`, `lib/pushPolicy.ts`, `lib/notificationInbox.ts`
- Test: `tests/notificationInbox.test.ts`, `tests/pushPolicy.test.ts`, `tests/meetingNotifications.integration.test.ts`

**Interfaces:**
- Produces:

```ts
export function dailyMeetingReminder(meetings: { title: string; startAt: Date }[]): string;
export async function autoReadPastMeetings(db: PrismaClient, now?: Date): Promise<number>;
```

- [ ] **Step 1: Viết test**

| Tên test | Khẳng định |
|---|---|
| `one reminder covers the whole day` | 1 họp: `Hôm nay bạn có họp “Kickoff” lúc 09:00.` 3 họp: `Hôm nay bạn có 3 cuộc họp: 09:00 Kickoff, 14:00 Duyệt KV, 16:30 Tổng kết.` luôn xếp theo giờ |
| `the daily reminder opens the calendar` | `notificationDestination({ type: "MEETING_REMINDER" })` là `/meetings` |
| `past meetings read themselves after a day` | họp kết thúc 25 giờ trước, mục lời mời 3 ngày tuổi: đã đọc. Họp hủy 25 giờ trước, dù chưa tới giờ họp: đã đọc |
| `recap items and recent items stay unread` | MEETING_RECAP_READY, MEETING_RECAP_FAILED, MEETING_RECAP_SHARED của họp đã qua 5 ngày, và mọi mục tạo trong 24 giờ qua: vẫn chưa đọc |
| `yesterday's reminder reads itself` | MEETING_REMINDER không có `meetingId`, tạo từ ngày hôm trước: đã đọc |

- [ ] **Step 2: Chạy, xác nhận fail**

- [ ] **Step 3: Sửa cron.** Gom theo người, một dòng `dedupeKey: meetings:<dateKey>:<userId>`, không có `meetingId`. Gọi `autoReadPastMeetings` sau phần nhắc họp. Không sửa phần nhắc việc và Google Chat phía trên.

- [ ] **Step 4: Kiểm tra Google Chat không đổi**

Run: `git diff origin/main -- lib/googleChat*.ts lib/taskGoogleChat.ts lib/projectChat*.ts app/api/cron/daily-digest/route.ts`
Expected: chỉ có thay đổi từ khối nhắc họp trở xuống trong route.ts.

- [ ] **Step 5: Chạy lại, xác nhận pass. Commit** `feat(meetings): send one daily meeting reminder`

---

### Task 6: Email lịch chỉ khi cần

**Files:**
- Modify: `lib/meetingMail.ts`, `app/actions/meetings.ts`
- Test: `tests/meetingMail.test.ts`, `tests/meetingNotifications.integration.test.ts`

**Interfaces:**
- Consumes: `updateEmailAudience`, hai cột `calendarEmailedAt`.
- Produces:

```ts
export function meetingMailThread(input: { meetingId: string; title: string; sender: string; firstMail: boolean }):
  { subject: string; messageId?: string; inReplyTo?: string };
export type MeetingMailRecipient = { userId: string; name: string; email: string };
export function cancelEmailRecipients(meeting: {
  calendarEmailedAt: Date | null; organizer: { id: string; name: string; email: string; isActive: boolean };
  attendees: { calendarEmailedAt: Date | null; user: { id: string; name: string; email: string; isActive: boolean } }[];
}): MeetingMailRecipient[];
```

- [ ] **Step 1: Viết test**

| Tên test | Khẳng định |
|---|---|
| `calendar mails of one meeting share a thread` | tiêu đề luôn là `Lịch họp: Kickoff`. Thư đầu có `messageId: <meeting-m1@creativestation.test>` và không có `inReplyTo`. Thư sau chỉ có `inReplyTo` bằng mã đó |
| `a cancellation goes to exactly the people who were mailed` | buổi chưa gửi thư: mảng rỗng. Buổi chỉ gửi thư cho c được thêm sau: chỉ có c. Người đã từ chối nhưng từng nhận thư mời: vẫn có |
| `a sent invitation marks only its recipients` | gửi REQUEST cho c thành công: chỉ dòng của c có `calendarEmailedAt`, gửi lỗi thì vẫn null |

`sendMeetingEmail` nhận thêm tham số thứ hai `deliver = sendEmail` để test không gọi SMTP.

- [ ] **Step 2: Chạy, xác nhận fail**

- [ ] **Step 3: Sửa mail và action.** `updateMeeting` gửi UPDATED cho `updated`, INVITED cho `invited`, REMOVED cho `removed`, mảng rỗng thì không gọi. Lấy tên và email từ dữ liệu đã đọc, chỉ người còn hoạt động. `cancelMeeting` và `cancelMeetingSeries` gửi từng buổi cho `cancelEmailRecipients`, rỗng thì không gửi. Người đã từ chối vẫn nhận thư hủy nếu từng nhận thư mời, vì lịch của họ có thể còn cuộc họp. Dòng đầu nội dung thư vẫn nói rõ mời, cập nhật hay hủy.

- [ ] **Step 4: Chạy lại, xác nhận pass. Commit** `feat(meetings): email only real calendar changes`

---

### Task 7: Khối Lịch họp trên trang Thông báo

**Files:**
- Create: `components/MeetingInboxBlock.tsx`
- Modify: `app/notifications/page.tsx`, `components/NotificationList.tsx`

**Interfaces:**
- Consumes: `loadMeetingInbox`, `meetingInboxSummary`, `awaitingReply`, `countUnread`, `MeetingResponseButtons` trong `components/MeetingActions.tsx`.

- [ ] **Step 1: Trang.** Danh sách và phân trang công việc loại các `type` bắt đầu bằng `MEETING_`. Số ở tab Chưa đọc lấy từ `countUnread`. Nút Đánh dấu tất cả đã đọc vẫn áp dụng cho cả họp và mục cũ hơn 7 ngày.

- [ ] **Step 2: Khối Lịch họp.** Một nút có `aria-expanded`, thu gọn sẵn, tiêu đề `Lịch họp`, bên cạnh là `meetingInboxSummary`. Không có mục họp nào thì không hiện khối. Mở ra, mỗi họp có câu thông báo, giờ và phòng khi có `live`, và:
  - `awaitingReply`: nút Tham dự, Từ chối.
  - `isOrganizer`: `5 tham dự, 1 từ chối, 1 chưa trả lời`, bỏ phần bằng 0.
  - Bấm vào mục thì đánh dấu đã đọc và mở đúng trang như `NotificationList` hiện nay.

- [ ] **Step 3: Trạng thái trống.** Tab Chưa đọc không có công việc nhưng có họp: chỉ hiện khối, không hiện câu "Bạn đã đọc hết thông báo."

- [ ] **Step 4: Kiểm tra trên trình duyệt** bằng `preview_start`, database local có dữ liệu mẫu, không cấu hình SMTP, Google hay VAPID:
  - Tiêu chí 14: tạo họp 8 người, trả lời, đổi giờ. Mỗi người một mục.
  - Tiêu chí 15: mở form sửa rồi lưu. Không ai có mục mới.
  - Tiêu chí 17: số trên chuông bằng số ở tab Chưa đọc sau mỗi bước.
  - Trả lời ngay trong khối, khối vẫn mở và số cập nhật.
  - Rộng 375px và 1280px, dùng Tab và Enter, console không có lỗi.

- [ ] **Step 5: Commit** `feat(notifications): group meetings in one block`

---

### Task 8: Kiểm tra toàn bộ

- [ ] **Step 1:** Chạy song song `npm run lint`, `npx tsc --noEmit`, `npm run build:app` và toàn bộ test kèm `TASKFLOW_TEST_DATABASE_URL`. Expected: không lỗi mới so với `origin/main`.
- [ ] **Step 2:** Áp toàn bộ migration vào một database trống, rồi vào một database đang ở phiên bản `origin/main` có dữ liệu họp mẫu. Expected: cả hai thành công, dữ liệu cũ còn nguyên.
- [ ] **Step 3:** Cập nhật mục thông báo và lịch họp trong `HUONG-DAN-SU-DUNG.md` theo hành vi mới.
- [ ] **Step 4:** Ghi lại việc cần thử thật trước khi phát hành: Gmail có gom thư mời, đổi giờ và hủy vào một chủ đề, và Google Calendar có cập nhật đúng sự kiện.
- [ ] **Step 5: Commit** `docs: describe grouped meeting notifications`

Push, mở PR và phát hành production chỉ làm khi có yêu cầu riêng.

## Cần thử thật trước khi phát hành

Môi trường local không có SMTP và VAPID nên các việc sau chưa kiểm tra được:

- Gmail gom thư mời, đổi giờ và hủy của một cuộc họp vào một chủ đề.
- Google Calendar cập nhật đúng sự kiện khi đổi giờ và xóa sự kiện khi hủy.
- Push đến điện thoại thật khi mời, đổi giờ, từ chối và nhắc họp buổi sáng. Bấm vào mở đúng trang.

Phát hành vào lúc không có cuộc họp nào sắp bắt đầu, vì họp bắt đầu đúng lúc chuyển phiên bản có thể được nhắc ghi biên bản hai lần. Không gọi tay cron `daily-digest` trong ngày phát hành.

### Chạy một lần ngay sau khi lên production

Migration chạy trước khi build xong, nên trong khoảng giữa đó code cũ vẫn gửi email lịch mà không đánh dấu người nhận. Không chạy bước này thì họ sẽ không nhận được thư hủy. Chạy ngay khi bản mới đã nhận truy cập, trước khi có nhiều người sửa lịch.

Thay hai mốc giờ UTC, dạng `2026-12-24 02:00:00`:

- `<MIGRATION_UTC>`: lúc migration bắt đầu, xem bằng `SELECT "started_at" AT TIME ZONE 'UTC' FROM "_prisma_migrations" WHERE "migration_name" = '20261224090000_meeting_notice_state'`.
- `<GO_LIVE_UTC>`: lúc bản mới bắt đầu nhận truy cập, xem ở trang deployment. Giờ Việt Nam trừ 7 tiếng.

```sql
BEGIN;

-- Người dự: xét riêng, vì code cũ có thể thêm người vào cuộc họp migration đã đánh dấu.
UPDATE "MeetingAttendee" AS a
SET "calendarEmailedAt" = m."createdAt"
FROM "Meeting" AS m
WHERE m."id" = a."meetingId"
  AND a."calendarEmailedAt" IS NULL
  AND a."createdAt" < TIMESTAMP '<GO_LIVE_UTC>'
  AND (
    (m."createdAt" >= TIMESTAMP '<MIGRATION_UTC>' AND m."createdAt" < TIMESTAMP '<GO_LIVE_UTC>')
    OR (m."updatedAt" >= TIMESTAMP '<MIGRATION_UTC>' AND m."updatedAt" < TIMESTAMP '<GO_LIVE_UTC>')
  )
  AND (
    m."seriesId" IS NULL
    OR m."sequence" > 0
    OR NOT EXISTS (
      SELECT 1 FROM "Meeting" AS earlier
      WHERE earlier."seriesId" = m."seriesId" AND earlier."startAt" < m."startAt"
    )
  );

-- Người tổ chức.
UPDATE "Meeting" AS m
SET "calendarEmailedAt" = m."createdAt"
WHERE m."calendarEmailedAt" IS NULL
  AND (
    (m."createdAt" >= TIMESTAMP '<MIGRATION_UTC>' AND m."createdAt" < TIMESTAMP '<GO_LIVE_UTC>')
    OR (m."updatedAt" >= TIMESTAMP '<MIGRATION_UTC>' AND m."updatedAt" < TIMESTAMP '<GO_LIVE_UTC>')
  )
  AND (
    m."seriesId" IS NULL
    OR m."sequence" > 0
    OR NOT EXISTS (
      SELECT 1 FROM "Meeting" AS earlier
      WHERE earlier."seriesId" = m."seriesId" AND earlier."startAt" < m."startAt"
    )
  );

COMMIT;
```
