import { prisma } from "@/lib/prisma";
import { after } from "next/server";
import { deliverPush } from "@/lib/webPush";
import { crmEnabled } from "./features";
import { filterCrmAllowedUserIds } from "./crm/access";

/** Tạo thông báo cho nhiều người nhận (tự loại trùng và loại bỏ id rỗng) */
export async function notify(
  userIds: (string | null | undefined)[],
  data: {
    type:
      | "CRM_DUE" | "CRM_OVERDUE" | "CRM_PIC_ASSIGNED" | "CRM_TASK_ASSIGNED" | "CRM_DRAFT" | "CRM_STAGE"
      | "CRM_NUDGE"
      | "TASK_ASSIGNED"
      | "TASK_COMPLETED"
      | "TASK_UPDATED"
      | "COMMENT"
      | "COMMENT_MENTION"
      | "TASK_FOLLOW"
      | "DEADLINE_REMINDER"
      | "RECOGNITION_RECEIVED"
      | "RECOGNITION_COMMENT"
      | "LEAVE_REQUEST"
      | "LEAVE_DECISION"
      | "MEETING_INVITED"
      | "MEETING_UPDATED"
      | "MEETING_CANCELLED"
      | "MEETING_RESPONSE"
      | "MEETING_REMINDER"
      | "MEETING_RECAP_READY"
      | "MEETING_RECAP_FAILED"
      | "MEETING_RECAP_SHARED"
      | "MEETING_RECAP_PROMPT"
      | "FINANCE_APPROVAL_REQUEST"
      | "FINANCE_APPROVAL_DECISION";
    message: string;
    taskId?: string;
    projectId?: string;
    clientId?: string;
    opportunityId?: string;
    recognitionId?: string;
    meetingId?: string;
    dedupeKey?: (userId: string) => string;
  },
) {
  // Việc dọn thông báo cũ (quá 30 ngày) do cron nhắc việc hàng ngày đảm nhiệm —
  // không dọn ở đây để khỏi tốn một lượt database cho mỗi lần tạo thông báo.
  let unique = [...new Set(userIds.filter((id): id is string => !!id))];
  if (unique.length === 0) return;
  if (data.projectId) {
    const members = await prisma.projectMember.findMany({
      where: {
        projectId: data.projectId,
        userId: { in: unique },
      },
      select: { userId: true },
    });
    const memberIds = new Set(members.map((m) => m.userId));
    unique = unique.filter((userId) => memberIds.has(userId));
    if (unique.length === 0) return;
  } else if (data.clientId || data.opportunityId) {
    if (!crmEnabled()) return;
    // crm54: only Admins and listed, active users receive CRM notifications.
    unique = await filterCrmAllowedUserIds(prisma, unique);
    if (!unique.length) return;
  } else if (data.type.startsWith("CRM_") && crmEnabled()) {
    unique = await filterCrmAllowedUserIds(prisma, unique);
    if (!unique.length) return;
  }

  const { dedupeKey, ...message } = data;
  if (dedupeKey) {
    const rows = unique.map((userId) => ({ ...message, userId, dedupeKey: dedupeKey(userId) }));
    const existing = await prisma.notification.findMany({
      where: { dedupeKey: { in: rows.map((row) => row.dedupeKey) } }, select: { dedupeKey: true },
    });
    const priorKeys = new Set(existing.map((row) => row.dedupeKey));
    const fresh = rows.filter((row) => !priorKeys.has(row.dedupeKey));
    if (!fresh.length) return;
    const created = await prisma.notification.createManyAndReturn({
      data: fresh, skipDuplicates: true, select: { userId: true },
    });
    unique = created.map(({ userId }) => userId);
    if (!unique.length) return;
  } else {
    await prisma.notification.createMany({ data: unique.map((userId) => ({ userId, ...message })) });
  }
  after(async () => {
    try { await deliverPush(unique, message); }
    catch { console.warn("Web push delivery could not be completed."); }
  });
}

/** Danh sách id người theo dõi task */
export async function followerIds(taskId: string): Promise<string[]> {
  const followers = await prisma.taskFollower.findMany({
    where: { taskId },
    select: { userId: true },
  });
  return followers.map((f) => f.userId);
}
