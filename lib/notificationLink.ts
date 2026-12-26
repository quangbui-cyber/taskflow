// Trang mở ra khi bấm một thông báo, dùng chung cho hộp thư và push. File này chạy được ở client.
type NotificationTarget = {
  type?: string;
  projectId?: string | null;
  taskId?: string | null;
  recognitionId?: string | null;
  meetingId?: string | null;
};

export function notificationLink(data: NotificationTarget): string | null {
  if (data.type?.startsWith("LEAVE_")) return "/leave";
  if (data.type?.startsWith("FINANCE_") && data.projectId) {
    return `/projects/${encodeURIComponent(data.projectId)}?tab=finance`;
  }
  if (data.recognitionId) return `/recognition?focus=${encodeURIComponent(data.recognitionId)}#recognition-${encodeURIComponent(data.recognitionId)}`;
  if (data.meetingId && data.type === "MEETING_RECAP_PROMPT") return `/meetings/${encodeURIComponent(data.meetingId)}/recap?record=1`;
  if (data.meetingId && data.type?.startsWith("MEETING_RECAP_")) return `/meetings/${encodeURIComponent(data.meetingId)}/recap`;
  if (data.meetingId) return `/meetings?focus=${encodeURIComponent(data.meetingId)}#meeting-${encodeURIComponent(data.meetingId)}`;
  // Nhắc họp gộp cả ngày không gắn cuộc họp nào.
  if (data.type === "MEETING_REMINDER") return "/meetings";
  if (data.projectId) return `/projects/${encodeURIComponent(data.projectId)}${data.taskId ? `?task=${encodeURIComponent(data.taskId)}` : ""}`;
  return null;
}
