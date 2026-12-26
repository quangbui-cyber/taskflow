-- AlterTable
ALTER TABLE "Meeting" ADD COLUMN     "calendarEmailedAt" TIMESTAMP(3),
ADD COLUMN     "startPromptedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "MeetingAttendee" ADD COLUMN     "calendarEmailedAt" TIMESTAMP(3);

-- Các cuộc họp code cũ đã gửi email lịch: họp lẻ, họp từng được sửa, và buổi đầu của mỗi chuỗi.
UPDATE "Meeting" AS m
SET "calendarEmailedAt" = m."createdAt"
WHERE m."seriesId" IS NULL
   OR m."sequence" > 0
   OR NOT EXISTS (
     SELECT 1 FROM "Meeting" AS earlier
     WHERE earlier."seriesId" = m."seriesId" AND earlier."startAt" < m."startAt"
   );

UPDATE "MeetingAttendee" AS a
SET "calendarEmailedAt" = m."calendarEmailedAt"
FROM "Meeting" AS m
WHERE m."id" = a."meetingId" AND m."calendarEmailedAt" IS NOT NULL;

-- Họp đã bắt đầu thì không nhắc ghi biên bản lần nữa lúc phát hành. Prisma lưu giờ UTC.
UPDATE "Meeting"
SET "startPromptedAt" = now() AT TIME ZONE 'UTC'
WHERE "startAt" <= now() AT TIME ZONE 'UTC';
