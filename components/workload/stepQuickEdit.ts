import { taskStatusChoices } from "@/lib/workload/taskReviewRules";
import { diffDays, isoToDateVN } from "@/lib/workload/timelineDates";
import type { TaskDTO } from "@/lib/types";
import type { ISODate } from "@/lib/workload/stageAContract";

/** Đổi ngày hạn, giữ giờ cũ (mặc định 17:00). Giờ bắt đầu đi cùng ngày với hạn nên dời hoặc bỏ theo. */
export function stepDuePatch(task: Pick<TaskDTO, "startDate" | "dueDate">, day: ISODate | null) {
  if (!day) return { dueDate: null, ...(task.startDate ? { startDate: null } : {}) };
  if (!task.dueDate) return { dueDate: new Date(day + "T17:00:00+07:00").toISOString() };
  const shift = diffDays(isoToDateVN(task.dueDate), day) * 86_400_000;
  const move = (iso: string) => new Date(new Date(iso).getTime() + shift).toISOString();
  return { dueDate: move(task.dueDate), ...(task.startDate ? { startDate: move(task.startDate) } : {}) };
}

/** Trạng thái khi bấm ô tick; null là người này không được chuyển. Bỏ tick thì về trạng thái trước đó. */
export function stepTickStatus(task: Pick<TaskDTO, "status" | "assigneeId" | "creator">, userId: string, reviewEnabled: boolean, before?: string) {
  const allowed = taskStatusChoices(task, userId, reviewEnabled).map(({ key }) => key as string);
  if (task.status !== "DONE") return allowed.includes("DONE") ? "DONE" : null;
  return [before, "TODO"].find((status) => status && status !== "DONE" && allowed.includes(status)) ?? null;
}
