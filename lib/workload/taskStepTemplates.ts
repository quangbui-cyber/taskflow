import { inWorkloadTransaction, type WorkloadWriteDb } from "./programMutation";
import { lockWorkloadSettingsTx } from "./settings";
import { resolveTemplateStepRole, roleNameKey } from "./stepHierarchy";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { ActionResult, SaveTaskTemplateInput, TaskTemplateDTO, TaskTemplateSummaryDTO } from "./stageAContract";
import { currentTimelineActor, type TimelineActor, type TimelineTx } from "./timelineAccess";
import { timelineForbidden } from "./timelineService";

const invalid = { ok: false, code: "INVALID", message: "Thông tin mẫu việc không hợp lệ" } as const;
export const staleTaskTemplate = { ok: false, code: "STALE", message: "Mẫu việc đã thay đổi" } as const;
const unknownRole = { ok: false, code: "INVALID", message: "Vai trò không có trong danh mục" } as const;
const missing = { ok: false, code: "NOT_FOUND", message: "Không tìm thấy mẫu việc" } as const;
const include = {
  owner: { select: { name: true } },
  steps: { orderBy: [{ sortOrder: "asc" }, { key: "asc" }] },
} satisfies Prisma.TaskStepTemplateInclude;

type Template = Prisma.TaskStepTemplateGetPayload<{ include: typeof include }>;
type Actor = { id: string; role: string };

function summary(row: Template, actor: Actor): TaskTemplateSummaryDTO {
  const isMine = row.ownerId === actor.id;
  return {
    id: row.id, name: row.name, ownerName: row.owner.name, isMine, shared: row.shared,
    canEdit: isMine || actor.role === "ADMIN", version: row.version, stepCount: row.steps.length,
  };
}

const visible = (actor: Actor) => ({ OR: [{ ownerId: actor.id }, { shared: true }] });

export async function findVisibleTaskTemplate(tx: TimelineTx, actor: Actor, id: string) {
  return tx.taskStepTemplate.findFirst({ where: { id, ...visible(actor) }, include });
}

export async function listTaskTemplates(db: WorkloadWriteDb, actor: TimelineActor): Promise<ActionResult<TaskTemplateSummaryDTO[]>> {
  const user = await currentTimelineActor(db, actor);
  if (!user) return timelineForbidden;
  const rows = await db.taskStepTemplate.findMany({ where: visible(user), include, orderBy: [{ name: "asc" }, { id: "asc" }] });
  return { ok: true, data: rows.map((row) => summary(row, user)) };
}

export async function getTaskTemplate(db: WorkloadWriteDb, actor: TimelineActor, id: string): Promise<ActionResult<TaskTemplateDTO>> {
  const user = await currentTimelineActor(db, actor);
  if (!user) return timelineForbidden;
  const row = await findVisibleTaskTemplate(db, user, id);
  if (!row) return missing;
  const roles = await db.workRole.findMany({ select: { id: true, name: true } });
  return {
    ok: true, data: {
      ...summary(row, user),
      steps: row.steps.map((step) => ({ key: step.key, title: step.title, dueOffset: step.dueOffset, ...resolveTemplateStepRole(step, roles) })),
    },
  };
}

const validVersion = (version: unknown): version is number =>
  typeof version === "number" && Number.isInteger(version) && version >= 1 && version < 2_147_483_647;

function parseSteps(input: SaveTaskTemplateInput) {
  if (!Array.isArray(input.steps) || !input.steps.length || input.steps.length > 200) return null;
  const steps = [];
  for (const [sortOrder, step] of input.steps.entries()) {
    const title = typeof step?.title === "string" ? step.title.trim() : "";
    if (!title || title.length > 240 || (step.roleLabel != null && typeof step.roleLabel !== "string") ||
      (step.dueOffset !== null && (!Number.isInteger(step.dueOffset) || Math.abs(step.dueOffset) > 3660))) return null;
    const roleLabel = step.roleLabel?.trim() || null;
    if (roleLabel && roleLabel.length > 160) return null;
    if (step.roleId !== null && (typeof step.roleId !== "string" || !step.roleId)) return null;
    steps.push({ title, sortOrder, roleLabel, roleId: step.roleId, dueOffset: step.dueOffset });
  }
  return steps;
}

export async function saveTaskTemplate(db: WorkloadWriteDb, actor: TimelineActor, input: SaveTaskTemplateInput): Promise<ActionResult<TaskTemplateSummaryDTO>> {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const steps = parseSteps(input);
  if (!name || name.length > 160 || !steps || typeof input.shared !== "boolean" ||
      (input.id && !validVersion(input.expectedVersion))) return invalid;

  return inWorkloadTransaction(db, async (tx) => {
    const user = await currentTimelineActor(tx, actor);
    if (!user) return timelineForbidden;
    await lockWorkloadSettingsTx(tx);
    const old = input.id ? await tx.taskStepTemplate.findUnique({ where: { id: input.id }, include }) : null;
    if (input.id && (!old || !summary(old, user).canEdit)) return timelineForbidden;
    if (old && old.version !== input.expectedVersion) return staleTaskTemplate;

    const data = { name, shared: input.shared };
    const roles = await tx.workRole.findMany({ select: { id: true, name: true, nameKey: true, active: true } });
    const activeIds = new Set(roles.filter(({ active }) => active).map(({ id }) => id));
    const byName = new Map(roles.map(({ nameKey, id }) => [nameKey, id]));
    if (steps.some(({ roleId }) => roleId !== null && !activeIds.has(roleId))) return unknownRole;
    const nextSteps = steps.map((step) => {
      const roleId = step.roleId ?? (step.roleLabel ? byName.get(roleNameKey(step.roleLabel)) ?? null : null);
      return { ...step, roleId, roleLabel: roleId ? null : step.roleLabel, key: old?.steps[step.sortOrder]?.key ?? randomUUID() };
    });
    let id: string;
    if (old) {
      const updated = await tx.taskStepTemplate.updateMany({
        where: { id: old.id, version: old.version },
        data: { ...data, version: { increment: 1 } },
      });
      if (!updated.count) return staleTaskTemplate;
      id = old.id;
      await tx.taskStepTemplateStep.deleteMany({ where: { templateId: id } });
    } else {
      id = (await tx.taskStepTemplate.create({ data: { ...data, ownerId: user.id } })).id;
    }
    await tx.taskStepTemplateStep.createMany({ data: nextSteps.map((step) => ({ ...step, templateId: id })) });
    const row = await tx.taskStepTemplate.findUniqueOrThrow({ where: { id }, include });
    const result = summary(row, user);
    await tx.workloadAudit.create({ data: {
      actorId: user.id, kind: "TASK_STEP_TEMPLATE_SAVED", entityType: "TASK_STEP_TEMPLATE",
      entityId: id, idempotencyKey: "task-step-template:save:" + id + ":" + row.version,
      after: { name, shared: row.shared, version: row.version, steps: nextSteps },
    } });
    return { ok: true, data: result };
  });
}

export async function deleteTaskTemplate(
  db: WorkloadWriteDb, actor: TimelineActor, input: { id: string; expectedVersion: number },
): Promise<ActionResult<null>> {
  if (!validVersion(input.expectedVersion)) return invalid;
  return inWorkloadTransaction(db, async (tx) => {
    const user = await currentTimelineActor(tx, actor);
    if (!user) return timelineForbidden;
    const old = await tx.taskStepTemplate.findUnique({ where: { id: input.id }, include });
    if (!old || !summary(old, user).canEdit) return timelineForbidden;
    const deleted = await tx.taskStepTemplate.deleteMany({ where: { id: old.id, version: input.expectedVersion } });
    if (!deleted.count) return staleTaskTemplate;
    await tx.workloadAudit.create({ data: {
      actorId: user.id, kind: "TASK_STEP_TEMPLATE_DELETED", entityType: "TASK_STEP_TEMPLATE",
      entityId: old.id, idempotencyKey: "task-step-template:delete:" + old.id + ":" + old.version,
      before: { name: old.name, shared: old.shared, version: old.version },
    } });
    return { ok: true, data: null };
  });
}
