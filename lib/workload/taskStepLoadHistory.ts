import { Prisma } from "@prisma/client";
import type { ISODate } from "./stageAContract";
import { isShellOn } from "./taskSteps";
import type { TimelineTx } from "./timelineAccess";
import { isISODate, startOfMonth } from "./timelineDates";

export type StepLoadEvent = {
  eventType: "STEP_ADDED" | "STEP_SCHEDULED" | "STEP_UNSCHEDULED" | "STEP_DELETED" | "STEP_ATTACHED" | "STEP_DETACHED";
  parentTaskId: string;
  stepIds: string[];
  sequence: number;
  effectiveOn: ISODate;
  shellFromAfter: ISODate | null;
  openLockIds: string[];
  scheduled?: boolean;
};

const eventTypes = new Set(["STEP_ADDED", "STEP_SCHEDULED", "STEP_UNSCHEDULED", "STEP_DELETED", "STEP_ATTACHED", "STEP_DETACHED"]);
const eventLimit = 20_000;

function parseEvent(value: Prisma.JsonValue, parentTaskId: string): StepLoadEvent {
  if (typeof value !== "object" || value === null || Array.isArray(value) ||
    value.parentTaskId !== parentTaskId || typeof value.eventType !== "string" || !eventTypes.has(value.eventType) ||
    (["STEP_ATTACHED", "STEP_DETACHED"].includes(value.eventType) && typeof value.scheduled !== "boolean") ||
    !isISODate(value.effectiveOn) || (value.shellFromAfter !== null && !isISODate(value.shellFromAfter)) ||
    typeof value.sequence !== "number" || !Number.isSafeInteger(value.sequence) || value.sequence < 1 ||
    !Array.isArray(value.stepIds) || !value.stepIds.length || !value.stepIds.every((id) => typeof id === "string") ||
    !Array.isArray(value.openLockIds) || !value.openLockIds.every((id) => typeof id === "string")) {
    throw new Error("Invalid task step audit data");
  }
  return value as StepLoadEvent;
}

export async function readTaskStepLoadEvents(tx: TimelineTx, ids: readonly string[]) {
  if (!ids.length) return [];
  const rows = await tx.$queryRaw<{ entityId: string; after: Prisma.JsonValue }[]>(Prisma.sql`
    SELECT "entityId", "after" FROM "WorkloadAudit"
    WHERE "entityType" = 'TASK_STEPS'
      AND ("entityId" IN (${Prisma.join(ids)}) OR ("after"->'stepIds') ?| ARRAY[${Prisma.join(ids)}]::text[])
    LIMIT ${eventLimit + 1}
  `);
  if (rows.length > eventLimit) throw new Error("Task step audit history is too large");
  return rows.map((row) => parseEvent(row.after, row.entityId));
}

export function projectTaskStepLoad(
  events: readonly StepLoadEvent[],
  lockedMonths: ReadonlyMap<ISODate, string>,
) {
  const ordered = [...events].sort((a, b) => a.sequence - b.sequence);
  const knownSteps = new Set(events.flatMap(({ stepIds }) => stepIds));
  const createdAsStep = new Set(events.filter(({ eventType }) => eventType === "STEP_ADDED").flatMap(({ stepIds }) => stepIds));
  const attached = new Set(events.filter(({ eventType }) => eventType === "STEP_ATTACHED").flatMap(({ stepIds }) => stepIds));
  const dayCache = new Map<ISODate, {
    shellParents: Set<string>; affiliations: Map<string, Map<string, boolean>>; detached: Set<string>; deleted: Set<string>;
  }>();

  function onDay(day: ISODate) {
    const cached = dayCache.get(day);
    if (cached) return cached;
    const lockId = lockedMonths.get(startOfMonth(day));
    const shellParents = new Set<string>();
    const affiliations = new Map<string, Map<string, boolean>>();
    const detached = new Set<string>();
    const deleted = new Set<string>();
    for (const event of ordered) {
      if (event.effectiveOn > day || (lockId && event.openLockIds.includes(lockId))) continue;
      const { eventType, parentTaskId } = event;
      if (eventType !== "STEP_ADDED") {
        if (isShellOn({ shellFrom: event.shellFromAfter }, day)) shellParents.add(parentTaskId);
        else shellParents.delete(parentTaskId);
      }
      for (const stepId of event.stepIds) {
        // Sequence is local to the parent. Removing one affiliation leaves a same-day transfer intact.
        const parents = affiliations.get(stepId) ?? new Map<string, boolean>();
        if (eventType === "STEP_DETACHED" || eventType === "STEP_DELETED") parents.delete(parentTaskId);
        else parents.set(parentTaskId, eventType === "STEP_SCHEDULED" || (eventType === "STEP_ATTACHED" && event.scheduled === true));
        affiliations.set(stepId, parents);
        if (eventType === "STEP_DETACHED") detached.add(stepId);
        if (eventType === "STEP_DELETED") deleted.add(stepId);
      }
    }
    const projection = { shellParents, affiliations, detached, deleted };
    dayCache.set(day, projection);
    return projection;
  }

  function isShellAt(taskId: string, day: ISODate) {
    return onDay(day).shellParents.has(taskId);
  }

  function acceptsLoad(task: { id: string; parentTaskId?: string | null }, day: ISODate) {
    const projection = onDay(day);
    if (projection.shellParents.has(task.id) || projection.deleted.has(task.id)) return false;
    const parents = projection.affiliations.get(task.id);
    if (parents?.size) return [...parents.values()].some(Boolean);
    if (projection.detached.has(task.id) || (attached.has(task.id) && !createdAsStep.has(task.id))) return true;
    return !task.parentTaskId && !knownSteps.has(task.id);
  }

  return { acceptsLoad, isShellAt };
}

export async function readOpenTaskShells(tx: TimelineTx, parentIds: readonly string[], from: ISODate, to: ISODate) {
  const uniqueIds = [...new Set(parentIds)];
  if (!uniqueIds.length) return projectTaskStepLoad([], new Map());
  if (uniqueIds.length > eventLimit) throw new Error("Task step count scope is too large");
  const [events, locks] = await Promise.all([
    readTaskStepLoadEvents(tx, uniqueIds),
    tx.workloadPeriodLock.findMany({
      where: { month: { gte: new Date(startOfMonth(from)), lte: new Date(startOfMonth(to)) } },
      select: { month: true, openedAuditId: true },
    }),
  ]);
  return projectTaskStepLoad(events, new Map(locks.map(({ month, openedAuditId }) => [
    month.toISOString().slice(0, 10), openedAuditId,
  ])));
}
