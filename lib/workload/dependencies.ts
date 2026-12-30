import type { DependencyDTO, TaskPlanDTO, TimelineConflictDTO, WorkCalendarDTO } from "./stageAContract";
import { addDays } from "./timelineDates";
import { MAX_WORKING_LAG, shiftWorkingBoundary } from "./workCalendar";

import { workloadId, workloadVersion } from "./validation";

export const MAX_TIMELINE_TASKS = 2_000;
export const MAX_TIMELINE_EDGES = 5_000;
type Edge = Pick<DependencyDTO, "id" | "predecessorId" | "successorId" | "type" | "lagWorkingDays">;
type Plan = Pick<TaskPlanDTO, "taskId" | "plannedStartOn" | "plannedEndOn">;

export function checkDependencyGraph(ids: readonly string[], edges: readonly Pick<Edge, "predecessorId" | "successorId">[]) {
  if (ids.length > MAX_TIMELINE_TASKS || edges.length > MAX_TIMELINE_EDGES) return "LIMIT";
  const incoming = new Map(ids.map((id) => [id, 0]));
  const outgoing = new Map<string, string[]>();
  for (const { predecessorId, successorId } of edges) {
    const count = incoming.get(successorId);
    if (!incoming.has(predecessorId) || count === undefined) return "INVALID";
    if (predecessorId === successorId) return "CYCLE";
    incoming.set(successorId, count + 1);
    const next = outgoing.get(predecessorId);
    if (next) next.push(successorId);
    else outgoing.set(predecessorId, [successorId]);
  }
  const queue = [...incoming].filter(([, count]) => count === 0).map(([id]) => id);
  for (let i = 0; i < queue.length; i++) {
    for (const id of outgoing.get(queue[i]) ?? []) {
      const next = incoming.get(id)! - 1;
      incoming.set(id, next);
      if (next === 0) queue.push(id);
    }
  }
  return queue.length === incoming.size ? "OK" : "CYCLE";
}

export function dependencyConflict(
  before: Plan,
  after: Plan,
  edge: Edge,
  calendar: WorkCalendarDTO | null,
): TimelineConflictDTO | null {
  if (!before.plannedStartOn || !before.plannedEndOn || !after.plannedStartOn || !after.plannedEndOn) return null;
  const actual = edge.type[1] === "F" ? addDays(after.plannedEndOn, 1) : after.plannedStartOn;
  const minimum = dependencyMinimum(before, edge, calendar);
  const context = { taskId: after.taskId, dependencyId: edge.id };
  if (!minimum) return { ...context, kind: "MISSING_CALENDAR", message: "Chưa có lịch làm việc phù hợp cho phụ thuộc" };
  return actual < minimum
    ? { ...context, kind: "DEPENDENCY", message: "Lịch chưa đáp ứng ràng buộc phụ thuộc" }
    : null;
}

export type DependencyProposalPatch = {
  operation: "UPSERT_DEPENDENCY" | "DELETE_DEPENDENCY";
  predecessorId: string;
  successorId: string;
  edgeId: string | null;
  expectedEdgeVersion: number | null;
  type: "FS" | "SS" | "FF" | "SF";
  lagWorkingDays: number;
  calendarVersionId: string;
};

export function isDependencyProposalPatch(value: unknown): value is DependencyProposalPatch {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== 8 || !Object.keys(row).every((key) =>
    ["operation", "predecessorId", "successorId", "edgeId", "expectedEdgeVersion", "type", "lagWorkingDays", "calendarVersionId"].includes(key))) return false;
  return (row.operation === "UPSERT_DEPENDENCY" || row.operation === "DELETE_DEPENDENCY") &&
    workloadId(row.predecessorId) && workloadId(row.successorId) && row.predecessorId !== row.successorId &&
    workloadId(row.calendarVersionId) && typeof row.type === "string" && ["FS", "SS", "FF", "SF"].includes(row.type) &&
    typeof row.lagWorkingDays === "number" && Number.isInteger(row.lagWorkingDays) && Math.abs(row.lagWorkingDays) <= MAX_WORKING_LAG &&
    (row.edgeId === null ? row.expectedEdgeVersion === null && row.operation !== "DELETE_DEPENDENCY"
      : workloadId(row.edgeId) && workloadVersion(row.expectedEdgeVersion));
}

export function dependencyMinimum(before: Plan, edge: Edge, calendar: WorkCalendarDTO | null) {
  if (!before.plannedStartOn || !before.plannedEndOn || !calendar) return null;
  return shiftWorkingBoundary(edge.type[0] === "F" ? addDays(before.plannedEndOn, 1) : before.plannedStartOn,
    edge.lagWorkingDays, calendar);
}
