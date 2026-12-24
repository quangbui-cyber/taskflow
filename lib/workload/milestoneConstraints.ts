import { randomUUID } from "node:crypto";
import { Prisma, type MilestoneTaskConstraint } from "@prisma/client";
import { workloadEnabled, workloadPlanningEnabled } from "../features";
import { assertOwnerAccess, assertTaskAccess } from "../taskAccess";
import type { ActionResult, MilestoneConstraintDTO, MilestoneConstraintInput, MilestoneDTO, TaskPlanDTO } from "./stageAContract";

type Tx = Prisma.TransactionClient;
type Actor = { id: string };

const forbidden = { ok: false, code: "FORBIDDEN", message: "Bạn không có quyền sửa ràng buộc này" } as const;
const stale = { ok: false, code: "STALE", message: "Ràng buộc đã thay đổi. Hãy tải lại" } as const;
const invalid = { ok: false, code: "INVALID", message: "Ràng buộc mốc không hợp lệ" } as const;

function serialize(row: MilestoneTaskConstraint): MilestoneConstraintDTO {
  return {
    id: row.id, milestoneId: row.milestoneId, taskId: row.taskId, boundary: row.boundary,
    relation: row.relation, calendarVersionId: row.calendarVersionId, version: row.version,
  };
}

export function evaluateMilestoneConstraints(
  plan: Pick<TaskPlanDTO, "taskId" | "plannedStartOn" | "plannedEndOn">,
  milestone: Pick<MilestoneDTO, "id" | "onDate" | "isFixed">,
  constraints: readonly MilestoneConstraintDTO[],
) {
  return constraints.flatMap<{ taskId: string; milestoneId: string; constraintId: string; kind: "FIXED_MILESTONE" | "MISSING_PLAN" }>((constraint) => {
    if (constraint.taskId !== plan.taskId || constraint.milestoneId !== milestone.id) return [];
    const onDate = constraint.boundary === "START" ? plan.plannedStartOn : plan.plannedEndOn;
    const context = { taskId: plan.taskId, milestoneId: milestone.id, constraintId: constraint.id };
    if (!onDate) return [{ ...context, kind: "MISSING_PLAN" as const }];
    const violated = constraint.relation === "ON_OR_BEFORE" ? onDate > milestone.onDate : onDate < milestone.onDate;
    return violated && milestone.isFixed ? [{ ...context, kind: "FIXED_MILESTONE" as const }] : [];
  });
}

async function activeActor(tx: Tx, actor: Actor) {
  if (!workloadEnabled()) return null;
  return tx.user.findFirst({
    where: { id: actor.id, isActive: true, deletedAt: null }, select: { id: true, role: true },
  });
}

async function lockWritableTarget(tx: Tx, actor: Actor, taskId: string, milestoneId: string) {
  if (workloadPlanningEnabled()) return null;
  const user = await activeActor(tx, actor);
  if (!user) return null;
  const [task] = await tx.$queryRaw<{ projectId: string | null }[]>`
    SELECT "projectId" FROM "Task" WHERE id = ${taskId} FOR UPDATE
  `;
  const [milestone] = await tx.$queryRaw<{ projectId: string }[]>`
    SELECT "projectId" FROM "ProjectMilestone" WHERE id = ${milestoneId} FOR UPDATE
  `;
  if (!task?.projectId || !milestone || task.projectId !== milestone.projectId) return null;
  const owner = { kind: "PROJECT" as const, id: task.projectId };
  if (!("ok" in await assertOwnerAccess(tx, user, owner, "CREATE_TASK"))) return null;
  if (!("task" in await assertTaskAccess(tx, user, taskId, "EDIT"))) return null;
  return task.projectId;
}

async function audit(
  tx: Tx, actor: Actor, projectId: string,
  before: MilestoneConstraintDTO | null, after: MilestoneConstraintDTO | null,
) {
  await tx.timelineAudit.create({
    data: {
      actorId: actor.id, projectId, sourceTaskId: (after ?? before)?.taskId,
      kind: after ? "MILESTONE_CONSTRAINT_SAVED" : "MILESTONE_CONSTRAINT_DELETED",
      before: before ?? Prisma.DbNull, after: after ?? Prisma.DbNull, idempotencyKey: randomUUID(),
    },
  });
}

export async function saveMilestoneConstraintTx(tx: Tx, actor: Actor, input: MilestoneConstraintInput): Promise<ActionResult<MilestoneConstraintDTO>> {
  if (
    !["START", "FINISH"].includes(input.boundary) ||
    !["ON_OR_BEFORE", "ON_OR_AFTER"].includes(input.relation) ||
    (input.id && (!Number.isInteger(input.expectedVersion) || (input.expectedVersion ?? 0) < 1))
  ) return invalid;

  const projectId = await lockWritableTarget(tx, actor, input.taskId, input.milestoneId);
  if (!projectId) return forbidden;
  if (await tx.task.findFirst({ where: { parentTaskId: input.taskId }, select: { id: true } })) {
    return { ...invalid, message: "Việc có bước không gắn mốc được" };
  }
  const existing = input.id ? await tx.milestoneTaskConstraint.findUnique({ where: { id: input.id } }) : null;
  if (input.id && (!existing || existing.taskId !== input.taskId || existing.milestoneId !== input.milestoneId)) return forbidden;
  if (existing && existing.version !== input.expectedVersion) return stale;

  const calendarVersionId = input.calendarVersionId === undefined ? existing?.calendarVersionId ?? null : input.calendarVersionId;
  if (calendarVersionId && !await tx.workCalendarVersion.findFirst({ where: { id: calendarVersionId, projectId }, select: { id: true } })) {
    return invalid;
  }

  const key = { milestoneId: input.milestoneId, taskId: input.taskId, boundary: input.boundary, relation: input.relation };
  const duplicate = await tx.milestoneTaskConstraint.findUnique({ where: { milestoneId_taskId_boundary_relation: key } });
  if (duplicate && duplicate.id !== input.id) return invalid;
  const saved = existing
    ? await tx.milestoneTaskConstraint.update({
      where: { id: existing.id, version: existing.version },
      data: { boundary: input.boundary, relation: input.relation, calendarVersionId, version: { increment: 1 } },
    })
    : await tx.milestoneTaskConstraint.create({ data: { ...key, calendarVersionId } });
  const dto = serialize(saved);
  await audit(tx, actor, projectId, existing ? serialize(existing) : null, dto);
  return { ok: true, data: dto };
}

export async function deleteMilestoneConstraintTx(
  tx: Tx, actor: Actor, input: { id: string; expectedVersion: number },
): Promise<ActionResult<null>> {
  if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) return invalid;
  const existing = await tx.milestoneTaskConstraint.findUnique({ where: { id: input.id } });
  if (!existing) return forbidden;
  const projectId = await lockWritableTarget(tx, actor, existing.taskId, existing.milestoneId);
  if (!projectId) return forbidden;
  const current = await tx.milestoneTaskConstraint.findUnique({ where: { id: input.id } });
  if (!current || current.version !== input.expectedVersion) return stale;
  const removed = await tx.milestoneTaskConstraint.deleteMany({ where: { id: input.id, version: input.expectedVersion } });
  if (!removed.count) return stale;
  await audit(tx, actor, projectId, serialize(current), null);
  return { ok: true, data: null };
}

export async function readMilestoneConstraints(tx: Tx, actor: Actor, projectId: string, take = 5_001): Promise<MilestoneConstraintDTO[]> {
  const user = await activeActor(tx, actor);
  if (!user || !("ok" in await assertOwnerAccess(tx, user, { kind: "PROJECT", id: projectId }, "VIEW"))) return [];
  // Native project VIEW governs every Task still assigned to that same project.
  const constraints = await tx.milestoneTaskConstraint.findMany({
    where: { task: { projectId }, milestone: { projectId } }, orderBy: { id: "asc" }, take,
  });
  return constraints.map(serialize);
}
