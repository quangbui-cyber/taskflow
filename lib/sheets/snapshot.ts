import type { Task, TaskTimelineGroup } from "@prisma/client";
import type { ParsedTask } from "./masterfile";

/**
 * Giá trị một dòng ở hai phía tại lần đồng bộ gần nhất. So với hiện tại để biết phía nào đã đổi (GS-01: cùng đổi thì app thắng).
 * Chỉ các trường đồng bộ được từ sheet; bên thực hiện đổi qua đề xuất kế hoạch nên không nằm ở đây.
 */
export type TaskSide = {
  title: string;
  description: string | null;
  status: string;
  assigneeId: string | null;
  start: string | null;
  end: string | null;
  groupId: string | null;
};
export type TaskSnapshot = { sheet: TaskSide & { personName: string | null }; app: TaskSide };
export type GroupSnapshot = { sheet: { name: string }; app: { name: string } };

export const TASK_FIELDS = ["title", "description", "status", "assigneeId", "plan", "groupId"] as const;
export type TaskField = (typeof TASK_FIELDS)[number];

const day = (date: Date | null) => date?.toISOString().slice(0, 10) ?? null;

export function appSide(task: Pick<Task, "title" | "description" | "status" | "assigneeId" | "plannedStartOn" | "plannedEndOn" | "timelineGroupId">): TaskSide {
  return {
    title: task.title, description: task.description, status: task.status, assigneeId: task.assigneeId,
    start: day(task.plannedStartOn), end: day(task.plannedEndOn), groupId: task.timelineGroupId,
  };
}

export function sheetSide(task: ParsedTask, assigneeId: string | null, groupId: string | null): TaskSnapshot["sheet"] {
  return {
    title: task.title, description: task.description, status: task.status, assigneeId, personName: task.personName,
    start: task.start, end: task.end, groupId,
  };
}

export function fieldValue(side: TaskSide, field: TaskField): string | null {
  if (field === "plan") return side.start || side.end ? `${side.start}..${side.end}` : null;
  return side[field];
}

export function groupSnapshot(group: Pick<TaskTimelineGroup, "name">, sheetName: string): GroupSnapshot {
  return { sheet: { name: sheetName }, app: { name: group.name } };
}

export function isTaskSnapshot(value: unknown): value is TaskSnapshot {
  const v = value as TaskSnapshot | null;
  return !!v && typeof v === "object" && !!v.sheet && !!v.app && typeof v.app.title === "string";
}

export function isGroupSnapshot(value: unknown): value is GroupSnapshot {
  const v = value as GroupSnapshot | null;
  return !!v && typeof v === "object" && typeof v.sheet?.name === "string" && typeof v.app?.name === "string";
}
