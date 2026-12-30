import { Bell } from "lucide-react";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { countUnread, INBOX_DAYS, loadMeetingInbox, MEETING_PREFIX, meetingInboxBlock } from "@/lib/notificationInbox";
import Sidebar from "@/components/Sidebar";
import NotificationList from "@/components/NotificationList";
import { dispatchWorkflowNotifications } from "@/lib/workflow/notifications";
import PushNotificationSettings from "@/components/PushNotificationSettings";
import { pushConfiguration } from "@/lib/webPush";

const PAGE_SIZE = 20;

type NotificationView = "all" | "unread" | "archive";

function daysBefore(now: Date, days: number) {
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}

export default async function NotificationsPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; page?: string }>;
}) {
  const user = await requireUser();
  await dispatchWorkflowNotifications();
  const params = await searchParams;
  const view: NotificationView =
    params.view === "unread" || params.view === "archive" ? params.view : "all";
  const requestedPage = Math.max(1, Number.parseInt(params.page ?? "1", 10) || 1);
  const now = new Date();
  const archiveCutoff = daysBefore(now, INBOX_DAYS);
  const deletionCutoff = daysBefore(now, 30);
  await prisma.notification.deleteMany({
    where: { createdAt: { lt: deletionCutoff } },
  });
  // Họp nằm trong khối Lịch họp; danh sách và phân trang chỉ tính phần còn lại.
  const notificationWhere = {
    userId: user.id,
    NOT: { type: { startsWith: MEETING_PREFIX } },
    createdAt:
      view === "archive"
        ? { gte: deletionCutoff, lt: archiveCutoff }
        : { gte: archiveCutoff },
    ...(view === "unread" ? { read: false } : {}),
  };

  const [totalNotifications, totalUnread, totalUnreadAll, meetingItems, sidebarProjects] = await Promise.all([
    prisma.notification.count({ where: notificationWhere }),
    countUnread(prisma, user.id, now),
    prisma.notification.count({
      where: { userId: user.id, read: false },
    }),
    loadMeetingInbox(prisma, user.id, view, now),
    prisma.project.findMany({
      where: { members: { some: { userId: user.id } } },
      select: {
        id: true,
        name: true,
        color: true,
        status: true,
        category: true,
        responsibleTeam: { select: { id: true, name: true } },
        responsibleGroup: { select: { id: true, name: true } },
        account: { select: { team: { select: { id: true, name: true } } } },
      },
      orderBy: { createdAt: "desc" },
    }),
  ]);
  const totalPages = Math.max(1, Math.ceil(totalNotifications / PAGE_SIZE));
  if (requestedPage > totalPages) {
    const query = view === "all" ? "" : `?view=${view}`;
    redirect(`/notifications${query}`);
  }

  const notifications = await prisma.notification.findMany({
    where: notificationWhere,
    include: { workflowRequest: { select: { module: true } } },
    orderBy: { createdAt: "desc" },
    skip: (requestedPage - 1) * PAGE_SIZE,
    take: PAGE_SIZE,
  });

  return (
    <div className="tf-shell">
      <Sidebar
        user={{ ...user }}
        projects={sidebarProjects}
        activeSection="notifications"
      />

      <main className="tf-main">
        <div className="tf-page-narrow space-y-6">
          <div>
            <div className="flex items-center gap-3">
              <span className="flex h-10 w-10 items-center justify-center rounded-[8px] bg-brand-50 text-brand-700">
                <Bell size={20} aria-hidden="true" />
              </span>
              <h1 className="tf-page-title">Thông báo</h1>
            </div>
          </div>

          <PushNotificationSettings publicKey={pushConfiguration()?.publicKey ?? null} />

          <NotificationList
            activeView={view}
            currentPage={requestedPage}
            initialNotifications={notifications.map((notification) => ({
              id: notification.id,
              type: notification.type,
              message: notification.message,
              projectId: notification.projectId,
              clientId: notification.clientId,
              opportunityId: notification.opportunityId,
              taskId: notification.taskId,
              recognitionId: notification.recognitionId,
              workflowRequestId: notification.workflowRequestId,
              workflowModule: notification.workflowRequest?.module ?? null,
              meetingId: notification.meetingId,
              read: notification.read,
              createdAt: notification.createdAt.toISOString(),
            }))}
            meetingInbox={meetingInboxBlock(meetingItems, now)}
            totalPages={totalPages}
            totalUnread={totalUnread}
            totalUnreadAll={totalUnreadAll}
          />
        </div>
      </main>
    </div>
  );
}
