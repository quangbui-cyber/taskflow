import type { CommentMention } from "@/lib/commentMentions";

export type CommentDTO = {
  id: string;
  body: string;
  mentions: CommentMention[];
  createdAt: string;
  author: { id: string; name: string; avatarUrl: string | null };
};

import type { TaskPlanDTO } from "./workload/stageAContract";

export type TaskDTO = {
  plan?: TaskPlanDTO;
  executionParty?: TaskExecutionParty;
  externalPartyName?: string | null;
  id: string;
  fromOpportunity?: boolean;
  title: string;
  description: string | null;
  result: string | null;
  status: string;
  priority: string;
  startDate: string | null;
  dueDate: string | null;
  order: number;
  assigneeId: string | null;
  creator: { id: string; name: string; avatarUrl: string | null };
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  comments: CommentDTO[];
  followers: { id: string; name: string; avatarUrl: string | null }[];
  files: TaskFileDTO[];
};

export const TASK_EXECUTION_PARTIES = [
  { key: "COMPANY", label: "Công ty" },
  { key: "CLIENT", label: "Khách hàng" },
  { key: "SUPPLIER", label: "Nhà cung cấp" },
] as const;

export type TaskExecutionParty = (typeof TASK_EXECUTION_PARTIES)[number]["key"];

export function parseTaskExecutionParty(value: unknown): TaskExecutionParty | undefined {
  return TASK_EXECUTION_PARTIES.find(({ key }) => key === value)?.key;
}

export function taskExecutionPartyLabel(value: TaskExecutionParty = "COMPANY") {
  return TASK_EXECUTION_PARTIES.find(({ key }) => key === value)?.label ?? TASK_EXECUTION_PARTIES[0].label;
}

export type TaskFileKind = "BRIEF" | "RESULT";

export type TaskFileDTO = {
  id: string;
  kind: TaskFileKind;
  name: string;
  mimeType: string;
  size: number;
  createdAt: string;
  /** Link mở trên Google Drive; null khi file còn lưu trong app. */
  driveUrl: string | null;
  uploader: { id: string; name: string } | null;
};

export type MemberDTO = {
  userId: string;
  role: string;
  user: { id: string; name: string; email: string; avatarUrl: string | null; isActive?: boolean };
};

export const STATUSES = [
  { key: "TODO", label: "Cần làm" },
  { key: "IN_PROGRESS", label: "Đang làm" },
  { key: "DONE", label: "Hoàn thành" },
] as const;

// Hệ thống đóng việc khi Cơ hội kết thúc không thắng; không đưa vào bộ chọn trạng thái.
export const TASK_REVIEW_STATUSES = [
  { key: "WAITING_APPROVAL", label: "Chờ duyệt" },
  { key: "CHANGES_REQUESTED", label: "Cần sửa" },
] as const;

export type TaskReviewStatus = (typeof TASK_REVIEW_STATUSES)[number]["key"];

export function isTaskReviewStatus(value: string): value is TaskReviewStatus {
  return TASK_REVIEW_STATUSES.some(({ key }) => key === value);
}

export const TASK_CANCELLED = "CANCELLED";
export const CLOSED_TASK_STATUSES = ["DONE", "CANCELLED"] as const;
export const OPEN_TASK_STATUS_FILTER = { notIn: ["DONE", "CANCELLED"] };
export function isClosedTaskStatus(status: string): boolean {
  return CLOSED_TASK_STATUSES.some((value) => value === status);
}
export function taskStatusLabel(status: string): string {
  return status === TASK_CANCELLED ? "Đã đóng" : [...STATUSES, ...TASK_REVIEW_STATUSES].find(({ key }) => key === status)?.label ?? status;
}

export const PROJECT_STATUSES = [
  { key: "BIDDING", label: "Bidding", color: "#f59e0b", className: "bg-amber-100 text-amber-700" },
  { key: "ON_PROCESS", label: "On Process", color: "#2563eb", className: "bg-blue-100 text-blue-700" },
  { key: "DONE", label: "Done", color: "#10b981", className: "bg-emerald-100 text-emerald-700" },
  { key: "FAIL", label: "Fail", color: "#ef4444", className: "bg-red-100 text-red-700" },
  { key: "PENDING", label: "Pending", color: "#8b5cf6", className: "bg-violet-100 text-violet-700" },
  { key: "CANCEL", label: "Cancel", color: "#71717a", className: "bg-zinc-200 text-zinc-700" },
] as const;

// Dự án chưa đóng (kể cả đang tạm dừng) vẫn cần một người chịu trách nhiệm,
// nên khi xoá tài khoản phải bàn giao các dự án này cho người khác.
export const OPEN_PROJECT_STATUSES = ["BIDDING", "ON_PROCESS", "PENDING"];

// Bảng màu 6 loại hình đã qua validator dataviz (phân biệt được với người
// mù màu, đủ tương phản trên nền trắng) — đừng đổi tuỳ tiện từng màu lẻ.
export const PROJECT_CATEGORIES = [
  { key: "INTERNAL", label: "Nội bộ", className: "bg-violet-50 text-violet-700" },
  { key: "CLIENT", label: "Khách hàng", className: "bg-blue-50 text-blue-700" },
] as const;

export type ProjectCategory = (typeof PROJECT_CATEGORIES)[number]["key"];

export function projectCategoryInfo(key: string) {
  return PROJECT_CATEGORIES.find((category) => category.key === key) ?? PROJECT_CATEGORIES[1];
}

export const PROJECT_TYPES = [
  { key: "TEAMBUILDING", label: "Teambuilding", color: "#0d9488", className: "bg-teal-100 text-teal-700" },
  { key: "MICE", label: "MICE", color: "#4f46e5", className: "bg-indigo-100 text-indigo-700" },
  { key: "ACTIVATION", label: "Activation", color: "#ea580c", className: "bg-orange-100 text-orange-700" },
  { key: "EVENT", label: "Event", color: "#db2777", className: "bg-pink-100 text-pink-700" },
  { key: "PUR", label: "Pur", color: "#65a30d", className: "bg-lime-100 text-lime-700" },
  { key: "OTHER", label: "Other", color: "#0891b2", className: "bg-cyan-100 text-cyan-700" },
] as const;

export function projectTypeInfo(key: string) {
  return (
    PROJECT_TYPES.find((t) => t.key === key) ??
    PROJECT_TYPES[PROJECT_TYPES.length - 1]
  );
}

export const ARCHIVED_PROJECT_STATUS_KEYS = [
  "DONE",
  "CANCEL",
  "PENDING",
  "FAIL",
] as const;

export function isArchivedProjectStatus(key: string) {
  return ARCHIVED_PROJECT_STATUS_KEYS.some((status) => status === key);
}

export function projectStatusInfo(key: string) {
  return (
    PROJECT_STATUSES.find((s) => s.key === key) ?? PROJECT_STATUSES[0]
  );
}

export function projectStatusColor(key: string) {
  return projectStatusInfo(key).color;
}

export function formatVND(amount: number) {
  //   = khoảng trắng không ngắt dòng — tránh ký hiệu ₫ rơi xuống dòng dưới
  return new Intl.NumberFormat("vi-VN").format(amount) + " ₫";
}

export const PRIORITIES = [
  { key: "LOW", label: "Thấp", className: "bg-emerald-50 text-emerald-700" },
  { key: "MEDIUM", label: "Trung bình", className: "bg-orange-50 text-orange-700" },
  { key: "HIGH", label: "Cao", className: "bg-red-100 text-red-700" },
] as const;
