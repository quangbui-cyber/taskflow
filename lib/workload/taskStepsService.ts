import { readTaskPlanWithParentDates } from "./taskPlan";
import { inWorkloadTransaction, type WorkloadWriteDb } from "./programMutation";
import { createHash, randomUUID } from "node:crypto";
import { Prisma, type Task } from "@prisma/client";
import { assertTaskAccess, isValidActiveAssignee } from "../taskAccess";
import { workloadEnabled } from "../features";
import { recordNewTaskRevisionsTx } from "./revisionBootstrap";
import { lockWorkloadSettingsTx } from "./settings";
import type { ActionResult, ApplyTaskTemplateInput, SubtaskDTO, TaskPlanDTO, TaskStepsDTO } from "./stageAContract";
import { canAddSubtask, nextSortOrder, shellFromAfterAdd, shellFromAfterRemove, stepAnchorDate, stepDueDate, stepEffectiveOn } from "./taskSteps";
import { checkStepOrder, structureBlockers } from "./stepHierarchy";
import { findVisibleTaskTemplate, staleTaskTemplate } from "./taskStepTemplates";
import { currentTimelineActor, type TimelineActor, type TimelineTx } from "./timelineAccess";
import { addDays, endOfMonth, isISODate, startOfMonth, isoToDateVN, todayVN } from "./timelineDates";
import { timelineAudit, timelineForbidden } from "./timelineService";
import { resolveCalendar } from "./workCalendar";

const invalid = { ok: false, code: "INVALID", message: "Thông tin bước không hợp lệ" } as const;
const dateOnly = (value: Date | null) => value?.toISOString().slice(0, 10) ?? null;
const dueDay = (task: Task) => task.dueDate ? isoToDateVN(task.dueDate.toISOString()) : null;
const anchorOf = (task: Task) => stepAnchorDate(dateOnly(task.plannedEndOn), dueDay(task));

function stepDto(task: Task): SubtaskDTO {
  return {
    taskId: task.id, title: task.title, status: task.status, assigneeId: task.assigneeId,
    plannedEndOn: dateOnly(task.plannedEndOn), dueOn: dueDay(task),
  };
}

async function readSteps(tx: TimelineTx, task: Task, editable: boolean): Promise<TaskStepsDTO> {
  const children = await tx.task.findMany({
    where: { parentTaskId: task.id, projectId: task.projectId },
    orderBy: [{ order: "asc" }, { id: "asc" }],
  });
  return {
    taskId: task.id, parentTaskId: task.parentTaskId, subtasks: children.map(stepDto),
    anchorDate: anchorOf(task), canEdit: editable && canAddSubtask({ ...task, parentTaskId: null }),
  };
}

export async function getTaskSteps(db: WorkloadWriteDb, actor: TimelineActor, taskId: string): Promise<ActionResult<TaskStepsDTO>> {
  return inWorkloadTransaction(db, async (tx) => {
    const user = await currentTimelineActor(tx, actor);
    if (!user) return timelineForbidden;
    const access = await assertTaskAccess(tx, user, taskId, "VIEW");
    if (!("task" in access) || !access.task.projectId) return timelineForbidden;
    const editable = "task" in await assertTaskAccess(tx, user, taskId, "EDIT");
    return { ok: true, data: await readSteps(tx, access.task, editable) };
  });
}

async function lockParent(tx: TimelineTx, actor: TimelineActor, id: string) {
  await lockWorkloadSettingsTx(tx);
  await tx.$queryRaw`SELECT id FROM "Task" WHERE id = ${id} FOR UPDATE`;
  const user = await currentTimelineActor(tx, actor);
  if (!user) return null;
  const access = await assertTaskAccess(tx, user, id, "EDIT");
  if (!("task" in access) || !access.task.projectId || !canAddSubtask(access.task)) return null;
  return { user, parent: { ...access.task, projectId: access.task.projectId } };
}

type StepEventType = "STEP_ADDED" | "STEP_SCHEDULED" | "STEP_UNSCHEDULED" | "STEP_DELETED" | "STEP_ATTACHED" | "STEP_DETACHED";

export async function lockStepParentTx(tx: TimelineTx, step: { parentTaskId: string | null }) {
  if (!step.parentTaskId) return;
  await lockWorkloadSettingsTx(tx);
  await tx.$queryRaw`SELECT id FROM "Task" WHERE id = ${step.parentTaskId} FOR UPDATE`;
}

async function recordStepEventTx(tx: TimelineTx, input: {
  actorId: string; projectId: string; parentTaskId: string; stepIds: string[];
  eventType: StepEventType; effectiveOn: string; shellFromBefore: string | null; shellFromAfter: string | null;
  scheduled?: boolean;
  receiptKey?: string;
}) {
  const { actorId, receiptKey, ...event } = input;
  const [locks, sequenceRows] = await Promise.all([
    tx.workloadPeriodLock.findMany({ orderBy: { month: "asc" }, select: { openedAuditId: true } }),
    tx.$queryRaw<{ sequence: number }[]>`
      SELECT COALESCE(MAX(("after"->>'sequence')::int), 0) + 1 AS sequence FROM "WorkloadAudit"
      WHERE "entityType" = 'TASK_STEPS' AND "entityId" = ${event.parentTaskId}
    `,
  ]);
  await tx.workloadAudit.create({ data: {
    actorId, kind: event.eventType === "STEP_ADDED" ? "TASK_STEP_ADDED" : "TASK_" + event.eventType,
    entityType: "TASK_STEPS", entityId: event.parentTaskId,
    idempotencyKey: receiptKey ?? "task-step:event:" + randomUUID(),
    after: { ...event, sequence: sequenceRows[0].sequence, openLockIds: locks.map(({ openedAuditId }) => openedAuditId) },
  } });
}

export async function nativeStepEffectiveOn(tx: TimelineTx, step: Task, start: string | null, today: string) {
  const [previous, lock, events] = await Promise.all([
    tx.taskPlanRevision.findFirst({
      where: { taskId: step.id, status: "APPLIED", validTo: null },
      select: { validFrom: true }, orderBy: { validFrom: "desc" },
    }),
    tx.workloadPeriodLock.findFirst({
      where: { month: { lte: new Date(startOfMonth(today)) } },
      orderBy: { month: "desc" }, select: { month: true },
    }),
    tx.$queryRaw<{ effectiveOn: string }[]>`
      SELECT "after"->>'effectiveOn' AS "effectiveOn" FROM "WorkloadAudit"
      WHERE "entityType" = 'TASK_STEPS' AND "entityId" = ${step.parentTaskId}
        AND ("after"->'stepIds') ? ${step.id}
      ORDER BY ("after"->>'sequence')::int DESC LIMIT 1
    `,
  ]);
  return stepEffectiveOn(today, start ?? today, {
    previousRevisionValidFrom: dateOnly(previous?.validFrom ?? null),
    firstUnlockedDay: lock ? addDays(endOfMonth(dateOnly(lock.month)!), 1) : null,
    lastStepEventOn: events[0]?.effectiveOn ?? null,
  });
}

export async function updateStepShellTx(
  tx: TimelineTx, actor: TimelineActor, before: Task, after: Task | null, effectiveOn: string,
) {
  if (!before.parentTaskId || !before.projectId) return;
  const parent = await tx.task.findUniqueOrThrow({ where: { id: before.parentTaskId }, select: { shellFrom: true } });
  const shellFromBefore = dateOnly(parent.shellFrom);
  const previousStart = before.status === "CANCELLED" ? null : dateOnly(before.plannedStartOn);
  const nextStart = !after || after.status === "CANCELLED" ? null : dateOnly(after.plannedStartOn);
  let shellFromAfter = shellFromBefore;
  let eventType: StepEventType;
  if (!after || (previousStart && !nextStart)) {
    eventType = after ? "STEP_UNSCHEDULED" : "STEP_DELETED";
    const remaining = await tx.task.findMany({
      where: { parentTaskId: before.parentTaskId, id: { not: before.id }, status: { not: "CANCELLED" },
        plannedStartOn: { not: null }, plannedEndOn: { not: null } },
      take: 1, select: { status: true, plannedStartOn: true, plannedEndOn: true },
    });
    shellFromAfter = shellFromAfterRemove(shellFromBefore, remaining.map((step) => ({
      ...step, plannedStartOn: dateOnly(step.plannedStartOn), plannedEndOn: dateOnly(step.plannedEndOn),
    })));
  } else if (nextStart && after && (nextStart !== previousStart || dateOnly(before.plannedEndOn) !== dateOnly(after.plannedEndOn))) {
    eventType = "STEP_SCHEDULED";
    if (!previousStart || nextStart < previousStart) shellFromAfter = shellFromAfterAdd(shellFromBefore, effectiveOn);
  } else {
    return;
  }
  const lostFinalChild = !after && !await tx.task.findFirst({
    where: { parentTaskId: before.parentTaskId }, select: { id: true },
  });
  if (shellFromAfter !== shellFromBefore || lostFinalChild) {
    await tx.task.update({ where: { id: before.parentTaskId }, data: { shellFrom: shellFromAfter ? new Date(shellFromAfter) : null, ...(lostFinalChild ? { parentDatesMode: null } : {}) } });
  }
  await recordStepEventTx(tx, {
    actorId: actor.id, projectId: before.projectId, parentTaskId: before.parentTaskId, stepIds: [before.id],
    eventType, effectiveOn, shellFromBefore, shellFromAfter,
  });
}
type NewStep = { title: string; assigneeId: string | null; dueDate: Date | null };
type OnAssignedSteps = (stepIds: readonly string[], actorId: string) => Promise<void>;

const invalidStructure = (message: string) => ({ ok: false, code: "INVALID", message } as const);

async function stepBlockers(tx: TimelineTx, user: { id: string; role: string }, ids: string[]) {
  const [dependencies, constraints] = await Promise.all([
    tx.taskDependency.findMany({
      where: { OR: [{ predecessorId: { in: ids } }, { successorId: { in: ids } }] },
      orderBy: { id: "asc" }, select: { predecessorId: true, successorId: true },
    }),
    tx.milestoneTaskConstraint.findMany({
      where: { taskId: { in: ids } }, orderBy: { id: "asc" },
      select: { milestoneId: true, milestone: { select: { title: true } } },
    }),
  ]);
  const endpoints = new Set(dependencies.flatMap(({ predecessorId, successorId }) => [predecessorId, successorId]));
  const titles = new Map<string, string>();
  for (const id of endpoints) {
    const access = await assertTaskAccess(tx, user, id, "VIEW");
    if ("task" in access) titles.set(id, access.task.title);
  }
  const milestones = new Map(constraints.map(({ milestoneId, milestone }) => [milestoneId, milestone.title]));
  const blockers = structureBlockers(dependencies, constraints, (id) => titles.get(id), (id) => milestones.get(id));
  return blockers.length
    ? { ok: false as const, code: "HAS_DEPENDENCIES" as const, message: "Gỡ phụ thuộc và ràng buộc mốc trước khi thêm bước", blockers }
    : null;
}

async function createSteps(
  tx: TimelineTx, actor: TimelineActor, parent: Task & { projectId: string }, steps: readonly NewStep[], receiptKey: string,
) {
  const largest = await tx.task.aggregate({ where: { projectId: parent.projectId }, _max: { order: true } });
  let order = largest._max.order ?? 0;
  const created = [];
  for (const step of steps) {
    created.push(await tx.task.create({ data: {
      ...step, creatorId: actor.id, projectId: parent.projectId, parentTaskId: parent.id,
      timelineGroupId: parent.timelineGroupId, planningVersion: 0, order: ++order,
    } }));
  }
  if (workloadEnabled()) await recordNewTaskRevisionsTx(tx, created);
  const shellFrom = dateOnly(parent.shellFrom);
  await recordStepEventTx(tx, {
    actorId: actor.id, projectId: parent.projectId, parentTaskId: parent.id,
    eventType: "STEP_ADDED", stepIds: created.map(({ id }) => id), effectiveOn: todayVN(created[0].createdAt),
    shellFromBefore: shellFrom, shellFromAfter: shellFrom, receiptKey,
  });
  return created;
}

export async function addSubtask(
  db: WorkloadWriteDb, actor: TimelineActor, input: { parentTaskId: string; title: string },
  onAssigned?: OnAssignedSteps,
): Promise<ActionResult<SubtaskDTO>> {
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (!title || title.length > 240) return invalid;
  const result = await inWorkloadTransaction<ActionResult<SubtaskDTO>>(db, async (tx) => {
    const locked = await lockParent(tx, actor, input.parentTaskId);
    if (!locked) return timelineForbidden;
    const { parent, user } = locked;
    const blocked = await stepBlockers(tx, user, [parent.id]);
    if (blocked) return blocked;
    const [step] = await createSteps(tx, actor, parent, [
      { title, assigneeId: parent.assigneeId, dueDate: null },
    ], "task-step:add:" + randomUUID());
    return { ok: true, data: stepDto(step) };
  });
  if (result.ok && onAssigned && "$transaction" in db) {
    await onAssigned([result.data.taskId], actor.id).catch(() => console.warn("Could not notify assigned task steps."));
  }
  return result;
}

export async function applyTaskTemplate(
  db: WorkloadWriteDb, actor: TimelineActor, input: ApplyTaskTemplateInput,
  onAssigned?: OnAssignedSteps,
): Promise<ActionResult<TaskStepsDTO>> {
  if (!Array.isArray(input.stepKeys) || !input.stepKeys.length || input.stepKeys.length > 200 ||
      input.stepKeys.some((key) => typeof key !== "string") ||
      new Set(input.stepKeys).size !== input.stepKeys.length || !Number.isInteger(input.templateVersion) ||
      !input.assignees || typeof input.assignees !== "object" || Array.isArray(input.assignees)) return invalid;

  const result = await inWorkloadTransaction<ActionResult<TaskStepsDTO> & { assignedIds?: string[] }>(db, async (tx) => {
    const locked = await lockParent(tx, actor, input.taskId);
    if (!locked) return timelineForbidden;
    const { parent, user } = locked;
    const blocked = await stepBlockers(tx, user, [parent.id]);
    if (blocked) return blocked;
    await tx.$queryRaw`SELECT id FROM "TaskStepTemplate" WHERE id = ${input.templateId} FOR SHARE`;
    const template = await findVisibleTaskTemplate(tx, user, input.templateId);
    if (!template) return timelineForbidden;
    if (template.version !== input.templateVersion) return staleTaskTemplate;
    const selected = template.steps.filter(({ key }) => input.stepKeys.includes(key));
    if (selected.length !== input.stepKeys.length) return invalid;
    const assignments = selected.map(({ key }) => Object.hasOwn(input.assignees, key) ? input.assignees[key] : null);
    if (assignments.some((id) => id !== null && typeof id !== "string")) return invalid;
    for (const id of new Set(assignments)) {
      if (id !== null && !await isValidActiveAssignee(tx, { kind: "PROJECT", id: parent.projectId }, id)) {
        return timelineForbidden;
      }
    }
    const digest = createHash("sha256").update(JSON.stringify([
      parent.id, template.id, template.version, selected.map(({ key }, index) => [key, assignments[index]]),
    ])).digest("hex");
    const receiptKey = "task-step:apply:" + digest;
    let assignedIds: string[] = [];
    if (!await tx.workloadAudit.findUnique({ where: { idempotencyKey: receiptKey }, select: { id: true } })) {
      const anchor = anchorOf(parent);
      const steps: NewStep[] = [];
      for (const [index, step] of selected.entries()) {
        const target = anchor === null || step.dueOffset === null ? null : addDays(anchor, step.dueOffset);
        if (target !== null && !isISODate(target)) return invalid;
        const calendar = target ? await resolveCalendar(tx, parent.projectId, target) : null;
        const dueOn = stepDueDate(anchor, step.dueOffset, calendar);
        if (dueOn !== null && !isISODate(dueOn)) return invalid;
        steps.push({
          title: step.title, assigneeId: assignments[index] ?? parent.assigneeId,
          dueDate: dueOn ? new Date(dueOn + "T17:00:00+07:00") : null,
        });
      }
      assignedIds = (await createSteps(tx, user, parent, steps, receiptKey)).map(({ id }) => id);
    }
    return { ok: true, data: await readSteps(tx, parent, true), assignedIds };
  });
  if (!result.ok) return result;
  if (result.assignedIds?.length && onAssigned && "$transaction" in db) {
    await onAssigned(result.assignedIds, actor.id).catch(() => console.warn("Could not notify assigned task steps."));
  }
  return { ok: true, data: result.data };
}

export async function deleteTaskWithSteps(db: WorkloadWriteDb, actor: { id: string; role: string }, taskId: string) {
  return inWorkloadTransaction(db, async (tx) => {
    await lockWorkloadSettingsTx(tx);
    const initial = await tx.task.findUnique({ where: { id: taskId }, select: { parentTaskId: true } });
    if (!initial) return { ok: true, task: null } as const;
    await lockStepParentTx(tx, initial);
    await tx.$queryRaw`SELECT id FROM "Task" WHERE id = ${taskId} FOR UPDATE`;
    const user = await tx.user.findFirst({
      where: { id: actor.id, isActive: true, deletedAt: null }, select: { id: true, role: true },
    });
    if (!user) return { ok: false, error: "Bạn không còn quyền xoá việc này." } as const;
    const access = await assertTaskAccess(tx, user, taskId, "DELETE");
    if (!("task" in access)) return { ok: false, error: access.error } as const;
    if (await tx.task.findFirst({ where: { parentTaskId: taskId }, select: { id: true } })) {
      return { ok: false, error: "Hãy xoá các bước trước khi xoá việc cha." } as const;
    }
    const task = await tx.task.delete({ where: { id: taskId } });
    await updateStepShellTx(tx, user, task, null, todayVN());
    return { ok: true, task } as const;
  });
}

export function resetParentDates(db: WorkloadWriteDb, actor: TimelineActor, taskId: string): Promise<ActionResult<TaskPlanDTO>> {
  return inWorkloadTransaction(db, async (tx) => {
    const locked = await lockParent(tx, actor, taskId);
    if (!locked) return timelineForbidden;
    const { parent, user } = locked;
    if (!await tx.task.findFirst({ where: { parentTaskId: taskId }, select: { id: true } })) {
      return { ok: false, code: "INVALID", message: "Việc chưa có bước" };
    }
    const saved = await tx.task.update({ where: { id: taskId }, data: { parentDatesMode: "AUTO" } });
    await timelineAudit(tx, user, parent.projectId, "PARENT_DATES_RESET",
      { parentDatesMode: parent.parentDatesMode }, { parentDatesMode: "AUTO" }, taskId);
    return { ok: true, data: await readTaskPlanWithParentDates(tx, saved, true) };
  });
}

export function setStepParent(db: WorkloadWriteDb, actor: TimelineActor, input: {
  taskId: string; parentTaskId: string | null; groupId?: string | null;
}): Promise<ActionResult<TaskStepsDTO>> {
  const { taskId, parentTaskId, groupId } = input;
  if (taskId === parentTaskId) return Promise.resolve(invalidStructure("Không gắn việc vào chính nó"));
  return inWorkloadTransaction(db, async (tx) => {
    await lockWorkloadSettingsTx(tx);
    const initial = await tx.task.findUnique({ where: { id: taskId }, select: { parentTaskId: true } });
    const parentIds = [...new Set([initial?.parentTaskId, parentTaskId].filter((id): id is string => Boolean(id)))];
    if (parentIds.length) {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM "Task" WHERE id IN (${Prisma.join(parentIds)}) ORDER BY id FOR UPDATE`);
    }
    await tx.$queryRaw`SELECT id FROM "Task" WHERE id = ${taskId} FOR UPDATE`;
    const user = await currentTimelineActor(tx, actor);
    if (!user) return timelineForbidden;
    const access = await assertTaskAccess(tx, user, taskId, "EDIT");
    if (!("task" in access)) return timelineForbidden;
    const task = access.task;
    const projectId = task.projectId;
    if (!projectId || !canAddSubtask({ ...task, parentTaskId: null })) return invalidStructure("Việc phải thuộc dự án nội bộ");
    if (!parentTaskId && !task.parentTaskId) return invalidStructure("Việc này không phải bước");
    if (groupId && !parentTaskId && !await tx.taskTimelineGroup.findFirst({ where: { id: groupId, projectId }, select: { id: true } })) {
      return invalidStructure("Giai đoạn không thuộc dự án này");
    }

    const parents = await tx.task.findMany({ where: { id: { in: parentIds } } });
    const oldParent = parents.find(({ id }) => id === task.parentTaskId);
    const newParent = parents.find(({ id }) => id === parentTaskId);
    if (parentTaskId && newParent?.projectId !== projectId) return invalidStructure("Việc cha phải cùng dự án");
    for (const parent of parents) {
      if (!("task" in await assertTaskAccess(tx, user, parent.id, "EDIT"))) return timelineForbidden;
    }
    if (parentTaskId && task.parentTaskId === parentTaskId) return { ok: true, data: await readSteps(tx, task, true) };
    if (newParent) {
      if (newParent.parentTaskId) return invalidStructure("Không gắn vào một bước");
      if (!canAddSubtask(newParent)) return invalidStructure("Việc cha phải thuộc dự án nội bộ");
      if (await tx.task.findFirst({ where: { parentTaskId: taskId }, select: { id: true } })) {
        return invalidStructure("Việc đã có bước không gắn vào việc khác được");
      }
      const blocked = await stepBlockers(tx, user, [task.id, newParent.id]);
      if (blocked) return blocked;
    }

    const today = todayVN();
    const month = startOfMonth(today);
    const lock = await tx.workloadPeriodLock.findFirst({
      where: { month: { lte: new Date(month) } }, orderBy: { month: "desc" }, select: { month: true },
    });
    const scheduled = task.status !== "CANCELLED" && Boolean(task.plannedStartOn && task.plannedEndOn);
    if (scheduled && dateOnly(lock?.month ?? null) === month) {
      return { ok: false, code: "PERIOD_LOCKED", message: "Tháng hiện tại đã khoá" };
    }
    const firstUnlocked = lock ? addDays(endOfMonth(dateOnly(lock.month)!), 1) : today;
    const effectiveOn = firstUnlocked > today ? firstUnlocked : today;
    const siblings = newParent ? await tx.task.findMany({
      where: { parentTaskId: newParent.id }, select: { order: true },
    }) : [];
    const saved = await tx.task.update({ where: { id: taskId }, data: {
      parentTaskId,
      ...(newParent ? {
        timelineGroupId: newParent.timelineGroupId,
        order: nextSortOrder(siblings.map(({ order }) => ({ sortOrder: order }))),
      } : groupId !== undefined ? { timelineGroupId: groupId } : {}),
    } });
    if (oldParent) {
      const remaining = await tx.task.findMany({
        where: { parentTaskId: oldParent.id }, select: { status: true, plannedStartOn: true, plannedEndOn: true },
      });
      const shellFromBefore = dateOnly(oldParent.shellFrom);
      const shellFromAfter = shellFromAfterRemove(shellFromBefore, remaining.map((step) => ({
        ...step, plannedStartOn: dateOnly(step.plannedStartOn), plannedEndOn: dateOnly(step.plannedEndOn),
      })));
      await tx.task.update({ where: { id: oldParent.id }, data: {
        shellFrom: shellFromAfter ? new Date(shellFromAfter) : null, ...(!remaining.length ? { parentDatesMode: null } : {}),
      } });
      await recordStepEventTx(tx, {
        actorId: user.id, projectId, parentTaskId: oldParent.id, stepIds: [taskId],
        eventType: "STEP_DETACHED", scheduled, effectiveOn, shellFromBefore, shellFromAfter,
      });
    }
    if (newParent) {
      const shellFromBefore = dateOnly(newParent.shellFrom);
      const shellFromAfter = scheduled ? shellFromAfterAdd(shellFromBefore, effectiveOn) : shellFromBefore;
      if (shellFromAfter && shellFromAfter !== shellFromBefore) {
        await tx.task.update({ where: { id: newParent.id }, data: { shellFrom: new Date(shellFromAfter) } });
      }
      await recordStepEventTx(tx, {
        actorId: user.id, projectId, parentTaskId: newParent.id, stepIds: [taskId],
        eventType: "STEP_ATTACHED", scheduled, effectiveOn, shellFromBefore, shellFromAfter,
      });
    }
    return { ok: true, data: await readSteps(tx, saved, true) };
  });
}

export function reorderSteps(db: WorkloadWriteDb, actor: TimelineActor, projectId: string, parentTaskId: string,
  orderedStepIds: string[]): Promise<ActionResult<null>> {
  if (!Array.isArray(orderedStepIds) || orderedStepIds.some((id) => typeof id !== "string")) return Promise.resolve(invalid);
  return inWorkloadTransaction(db, async (tx) => {
    const locked = await lockParent(tx, actor, parentTaskId);
    if (!locked || locked.parent.projectId !== projectId) return timelineForbidden;
    const children = await tx.$queryRaw<{ id: string; order: number }[]>`
      SELECT id, "order" FROM "Task" WHERE "parentTaskId" = ${parentTaskId} ORDER BY id FOR UPDATE
    `;
    const before = [...children].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id)).map(({ id }) => id);
    const check = checkStepOrder(before, orderedStepIds);
    if (!check.ok) return check;
    const orderById = new Map(children.map(({ id, order }) => [id, order]));
    let changed = false;
    for (const [index, id] of orderedStepIds.entries()) {
      if (orderById.get(id) === index + 1) continue;
      await tx.task.update({ where: { id }, data: { order: index + 1 } });
      changed = true;
    }
    if (changed) await timelineAudit(tx, locked.user, projectId, "STEPS_REORDERED",
      { orderedStepIds: before }, { orderedStepIds }, parentTaskId);
    return { ok: true, data: null };
  });
}

