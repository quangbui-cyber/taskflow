"use client";

import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ownerHref } from "@/lib/workOwner";
import { isCrmNotificationType } from "@/lib/crm/notificationDisplay";
import {
  CalendarCheck,
  Handshake,
  Cake,
  CalendarDays,
  AlarmClock,
  Bell,
  CheckCheck,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Eye,
  FileText,
  Inbox,
  MessageSquare,
  RefreshCw,
  Star,
  type LucideIcon,
} from "lucide-react";
import {
  markAllNotificationsRead,
  markNotificationRead,
} from "@/app/actions/notifications";
import MeetingInboxBlock from "@/components/MeetingInboxBlock";
import type { MeetingInboxEntry } from "@/lib/notificationInbox";
import { notificationLink } from "@/lib/notificationLink";

export type NotificationItem = {
  id: string;
  type: string;
  message: string;
  projectId: string | null;
  clientId?: string | null;
  opportunityId?: string | null;
  taskId: string | null;
  recognitionId: string | null;
  workflowRequestId: string | null;
  workflowModule: string | null;
  meetingId: string | null;
  read: boolean;
  createdAt: string;
};

const TYPE_ICON: Record<string, LucideIcon> = {
  TASK_ASSIGNED: Inbox,
  TASK_COMPLETED: CheckCircle2,
  TASK_UPDATED: RefreshCw,
  COMMENT: MessageSquare,
  COMMENT_MENTION: MessageSquare,
  TASK_FOLLOW: Eye,
  DEADLINE_REMINDER: AlarmClock,
  RECOGNITION_RECEIVED: Star,
  RECOGNITION_COMMENT: MessageSquare,
  LEAVE_REQUEST: CalendarDays,
  LEAVE_DECISION: CalendarDays,
  FINANCE_APPROVAL_REQUEST: FileText,
  FINANCE_APPROVAL_DECISION: FileText,
  BIRTHDAY_GREETING: Cake,
};

function timeAgo(value: string): string {
  const date = new Date(value);
  const seconds = Math.floor((Date.now() - date.getTime()) / 1000);
  if (seconds < 60) return "vừa xong";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} phút trước`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} giờ trước`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} ngày trước`;
  return date.toLocaleDateString("vi-VN");
}

export default function NotificationList({
  activeView,
  currentPage,
  initialNotifications,
  meetingInbox,
  totalPages,
  totalUnread: initialTotalUnread,
  totalUnreadAll: initialTotalUnreadAll,
}: {
  activeView: "all" | "unread" | "archive";
  currentPage: number;
  initialNotifications: NotificationItem[];
  meetingInbox: { summary: string; entries: MeetingInboxEntry[] };
  totalPages: number;
  totalUnread: number;
  totalUnreadAll: number;
}) {
  const router = useRouter();
  const serverInbox = {
    notifications: initialNotifications,
    meetings: meetingInbox.entries,
    totalUnread: initialTotalUnread,
    totalUnreadAll: initialTotalUnreadAll,
  };
  const [inbox, setInbox] = useState(serverInbox);
  const [syncedNotifications, setSyncedNotifications] = useState(initialNotifications);
  const [readingId, setReadingId] = useState<string | null>(null);
  const [isMarkingAllRead, setIsMarkingAllRead] = useState(false);
  const [, startTransition] = useTransition();

  // Mỗi lần server trả dữ liệu là một mảng mới: thay trạng thái "đã đọc" tạm bằng
  // dữ liệu đó mà không dựng lại danh sách, để khối Lịch họp vẫn mở.
  if (syncedNotifications !== initialNotifications) {
    setSyncedNotifications(initialNotifications);
    setInbox(serverInbox);
    setReadingId(null);
    setIsMarkingAllRead(false);
  }
  const { notifications, meetings, totalUnread, totalUnreadAll } = inbox;

  // Trang này không tự tải lại: trên điện thoại, mở lại trình duyệt chỉ hiện bản
  // cũ đang lưu. Lấy dữ liệu mới khi quay lại tab và định kỳ khi đang mở.
  useEffect(() => {
    const REFRESH_MS = 60_000;
    let lastRefresh = Date.now();
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      lastRefresh = Date.now();
      router.refresh();
    };
    const onReturn = () => {
      // Quay lại ngay sau vài giây thì chưa cần tải lại.
      if (Date.now() - lastRefresh > 5_000) refresh();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) refresh();
    };
    const timer = window.setInterval(refresh, REFRESH_MS);
    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("focus", onReturn);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("focus", onReturn);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [router]);

  const pageHref = (page: number) => {
    const params = new URLSearchParams();
    if (activeView !== "all") params.set("view", activeView);
    if (page > 1) params.set("page", String(page));
    const query = params.toString();
    return query ? `/notifications?${query}` : "/notifications";
  };

  function openNotification(notification: NotificationItem | MeetingInboxEntry) {
    if (readingId || isMarkingAllRead) return;

    // Thông báo CRM (cơ hội / khách) mở đúng trang của đối tượng đó; còn lại dùng bảng đường dẫn chung.
    const crm = notification as { opportunityId?: string | null; clientId?: string | null; projectId?: string | null; taskId?: string | null };
    const crmOwner = crm.opportunityId
      ? { kind: "OPPORTUNITY" as const, id: crm.opportunityId }
      : crm.clientId
        ? { kind: "CLIENT" as const, id: crm.clientId }
        : null;
    // Yêu cầu quy trình (chi phí / workflow) mở đúng yêu cầu đó.
    const wf = notification as { workflowRequestId?: string | null; workflowModule?: string | null; projectId?: string | null };
    const workflowLink = wf.workflowRequestId
      ? wf.workflowModule === "COSTFLOW" && wf.projectId
        ? `/projects/${wf.projectId}/costflow#request-${wf.workflowRequestId}`
        : `/workflow/${wf.workflowRequestId}`
      : null;
    const destination =
      workflowLink ??
      (crmOwner && !crm.projectId
        ? ownerHref(crmOwner, crm.taskId ?? undefined)
        : notificationLink(notification));

    if (notification.read) {
      if (destination) router.push(destination);
      return;
    }

    const markRead = <T extends { id: string; read: boolean }>(item: T): T =>
      item.id === notification.id ? { ...item, read: true } : item;
    const optimistic = {
      notifications: notifications.map(markRead),
      meetings: meetings.map(markRead),
      totalUnread: activeView === "archive" ? totalUnread : Math.max(0, totalUnread - 1),
      totalUnreadAll: Math.max(0, totalUnreadAll - 1),
    };
    setReadingId(notification.id);
    setInbox(optimistic);

    startTransition(async () => {
      try {
        await markNotificationRead(notification.id);
        if (destination) {
          router.push(destination);
        } else {
          router.refresh();
        }
      } catch {
        // Dữ liệu mới từ server đã thay bản tạm thì giữ dữ liệu mới.
        setInbox((current) => (current === optimistic ? inbox : current));
      } finally {
        setReadingId((current) => (current === notification.id ? null : current));
      }
    });
  }

  function markAllRead() {
    if (totalUnreadAll === 0 || readingId || isMarkingAllRead) return;

    const optimistic = {
      notifications: notifications.map((item) => ({ ...item, read: true })),
      meetings: meetings.map((item) => ({ ...item, read: true })),
      totalUnread: 0,
      totalUnreadAll: 0,
    };
    setIsMarkingAllRead(true);
    setInbox(optimistic);

    startTransition(async () => {
      try {
        await markAllNotificationsRead();
        router.refresh();
      } catch {
        setInbox((current) => (current === optimistic ? inbox : current));
      } finally {
        setIsMarkingAllRead(false);
      }
    });
  }

  return (
    <div className="tf-panel overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 px-4 py-3">
        <div className="tf-scroll-tabs inline-flex rounded-[7px] bg-zinc-100 p-1" aria-label="Lọc thông báo">
          <Link
            href="/notifications"
            aria-current={activeView === "all" ? "page" : undefined}
            className={`inline-flex min-h-10 items-center rounded-[6px] px-3 text-sm font-medium transition-colors ${
              activeView === "all"
                ? "bg-white text-zinc-900 shadow-sm"
                : "text-zinc-500 hover:text-zinc-800"
            }`}
          >
            Tất cả
          </Link>
          <Link
            href="/notifications?view=unread"
            aria-current={activeView === "unread" ? "page" : undefined}
            className={`inline-flex min-h-10 items-center gap-2 rounded-[6px] px-3 text-sm font-medium transition-colors ${
              activeView === "unread"
                ? "bg-white text-zinc-900 shadow-sm"
                : "text-zinc-500 hover:text-zinc-800"
            }`}
          >
            Chưa đọc
            {totalUnread > 0 && (
              <span className="min-w-5 rounded-full bg-brand-400 px-1.5 text-center text-[10px] font-bold leading-5 text-zinc-950">
                {totalUnread > 99 ? "99+" : totalUnread}
              </span>
            )}
          </Link>
          <Link
            href="/notifications?view=archive"
            aria-current={activeView === "archive" ? "page" : undefined}
            className={`inline-flex min-h-10 items-center rounded-[6px] px-3 text-sm font-medium transition-colors ${
              activeView === "archive"
                ? "bg-white text-zinc-900 shadow-sm"
                : "text-zinc-500 hover:text-zinc-800"
            }`}
          >
            Lưu trữ
          </Link>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={markAllRead}
            disabled={totalUnreadAll === 0 || Boolean(readingId) || isMarkingAllRead}
            className="tf-button-secondary min-h-10 px-3"
          >
            <CheckCheck size={16} aria-hidden="true" />
            {isMarkingAllRead ? "Đang đánh dấu..." : "Đánh dấu tất cả đã đọc"}
          </button>
        </div>
      </div>

      {meetings.length > 0 && (
        <MeetingInboxBlock
          entries={meetings}
          summary={meetingInbox.summary}
          readingId={readingId}
          onOpen={openNotification}
        />
      )}

      {notifications.length === 0 && meetings.length === 0 ? (
        <div className="tf-empty px-5 py-8">
          {activeView === "unread"
            ? "Bạn đã đọc hết thông báo."
            : activeView === "archive"
              ? "Chưa có thông báo nào quá 7 ngày."
              : "Chưa có thông báo nào."}
        </div>
      ) : notifications.length > 0 && (
        <ul className="divide-y divide-zinc-100">
          {notifications.map((notification) => {
            const Icon = isCrmNotificationType(notification.type) ? Handshake : TYPE_ICON[notification.type] ?? Bell;
            const isReading = readingId === notification.id;

            return (
              <li key={notification.id}>
                <button
                  type="button"
                  onClick={() => openNotification(notification)}
                  disabled={isReading}
                  className={`group flex w-full gap-3 px-4 py-3.5 text-left transition-colors sm:px-5 ${
                    notification.read
                      ? "bg-white hover:bg-zinc-50"
                      : "bg-brand-50/65 hover:bg-brand-50"
                  } disabled:cursor-wait disabled:opacity-70`}
                  aria-label={`${notification.read ? "Đã đọc" : "Chưa đọc"}: ${notification.message}`}
                >
                  <span
                    className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-[8px] ${
                      notification.read
                        ? "bg-zinc-100 text-zinc-500"
                        : "bg-brand-100 text-brand-700"
                    }`}
                  >
                    <Icon size={18} strokeWidth={1.8} aria-hidden="true" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span
                      className={`block text-sm leading-5 ${
                        notification.read
                          ? "font-normal text-zinc-600"
                          : "font-semibold text-zinc-900"
                      }`}
                    >
                      {notification.message}
                    </span>
                    <span className="mt-1 block text-xs text-zinc-400">
                      {timeAgo(notification.createdAt)}
                    </span>
                  </span>
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center">
                    {!notification.read && (
                      <span
                        className="h-2.5 w-2.5 rounded-full bg-brand-400 ring-4 ring-brand-100"
                        title="Chưa đọc"
                        aria-hidden="true"
                      />
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {totalPages > 1 && (
        <nav
          className="flex items-center justify-between border-t border-zinc-200 px-4 py-3 sm:px-5"
          aria-label="Phân trang thông báo"
        >
          {currentPage > 1 ? (
            <Link
              href={pageHref(currentPage - 1)}
              className="tf-button-secondary min-h-9 px-3"
            >
              <ChevronLeft size={16} aria-hidden="true" />
              Trang trước
            </Link>
          ) : (
            <span className="min-h-9" />
          )}
          <span className="text-xs font-medium text-zinc-500">
            Trang {currentPage} / {totalPages}
          </span>
          {currentPage < totalPages ? (
            <Link
              href={pageHref(currentPage + 1)}
              className="tf-button-secondary min-h-9 px-3"
            >
              Trang sau
              <ChevronRight size={16} aria-hidden="true" />
            </Link>
          ) : (
            <span className="min-h-9" />
          )}
        </nav>
      )}
    </div>
  );
}
