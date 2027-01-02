import { randomUUID } from "node:crypto";
import { workloadEnabled } from "../features";
import { assertOwnerAccess, isValidActiveAssignee } from "../taskAccess";
import { inWorkloadTransaction, type WorkloadWriteDb } from "./programMutation";
import { lockWorkloadSettingsTx } from "./settings";
import { placeRole, roleNameKey } from "./stepHierarchy";
import type { ActionResult, ProjectRoleDTO, RoleDTO, RoleInput } from "./stageAContract";
import { currentTimelineActor, type TimelineActor } from "./timelineAccess";

const forbidden = { ok: false, code: "FORBIDDEN", message: "Bạn không có quyền thực hiện thao tác này" } as const;
const invalid = { ok: false, code: "INVALID", message: "Thông tin vai trò không hợp lệ" } as const;
const duplicate = { ok: false, code: "INVALID", message: "Vai trò này đã có" } as const;
const missing = { ok: false, code: "INVALID", message: "Vai trò không có trong danh mục" } as const;
const badMember = { ok: false, code: "INVALID", message: "Người được chọn phải là thành viên đang hoạt động của dự án" } as const;

export function projectRoleSettingsTab() {
  return workloadEnabled() ? { key: "roles" as const, label: "Vai trò dự án" } : null;
}

const roleFields = { id: true, name: true, sortOrder: true, active: true } as const;
const roleOrder = [{ sortOrder: "asc" as const }, { id: "asc" as const }];

export async function listRoles(db: WorkloadWriteDb, actor: TimelineActor): Promise<ActionResult<RoleDTO[]>> {
  if (!await currentTimelineActor(db, actor)) return forbidden;
  const data = await db.workRole.findMany({ select: roleFields, orderBy: roleOrder });
  return { ok: true, data };
}

export function saveRole(db: WorkloadWriteDb, actor: TimelineActor, input: RoleInput): Promise<ActionResult<RoleDTO>> {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name || name.length > 160 || (input.sortOrder !== undefined && !Number.isFinite(input.sortOrder)) ||
      (input.active !== undefined && typeof input.active !== "boolean")) return Promise.resolve(invalid);
  const nameKey = roleNameKey(name);
  return inWorkloadTransaction(db, async (tx) => {
    await lockWorkloadSettingsTx(tx);
    const user = await currentTimelineActor(tx, actor);
    if (user?.role !== "ADMIN") return forbidden;
    await tx.$queryRaw`SELECT id FROM "WorkRole" ORDER BY id FOR UPDATE`;
    const roles = await tx.workRole.findMany({ orderBy: roleOrder });
    const old = input.id ? roles.find((row) => row.id === input.id) : null;
    if (input.id && !old) return missing;
    if (roles.some((row) => row.nameKey === nameKey && row.id !== old?.id)) return duplicate;
    const data = { name, nameKey, active: input.active ?? old?.active ?? true };
    const saved = old ? await tx.workRole.update({ where: { id: old.id }, data, select: roleFields }) :
      await tx.workRole.create({
        data: { ...data, sortOrder: (roles.at(-1)?.sortOrder ?? 0) + 1 }, select: roleFields,
      });
    const ordered = placeRole([...roles.filter(({ id }) => id !== saved.id).map(({ id, name, sortOrder, active }) =>
      ({ id, name, sortOrder, active })), saved], saved.id, input.sortOrder);
    const previousOrder = new Map(roles.map(({ id, sortOrder }) => [id, sortOrder]));
    previousOrder.set(saved.id, saved.sortOrder);
    for (const role of ordered) {
      if (previousOrder.get(role.id) === role.sortOrder) continue;
      await tx.workRole.update({ where: { id: role.id }, data: { sortOrder: role.sortOrder } });
    }
    const result = ordered.find(({ id }) => id === saved.id)!;
    await tx.workloadAudit.create({ data: {
      actorId: user.id, kind: "WORK_ROLE_SAVED", entityType: "WORK_ROLE", entityId: saved.id,
      idempotencyKey: "work-role:" + randomUUID(),
      ...(old ? { before: { name: old.name, active: old.active, sortOrder: old.sortOrder } } : {}),
      after: { ...result, order: ordered.map(({ id }) => id) },
    } });
    return { ok: true, data: result };
  });
}

export function getProjectRoles(db: WorkloadWriteDb, actor: TimelineActor, projectId: string): Promise<ActionResult<ProjectRoleDTO[]>> {
  return inWorkloadTransaction(db, async (tx) => {
    const user = await currentTimelineActor(tx, actor);
    if (!user || !("ok" in await assertOwnerAccess(tx, user, { kind: "PROJECT", id: projectId }, "VIEW"))) return forbidden;
    const [roles, members] = await Promise.all([
      tx.workRole.findMany({
        where: { active: true }, orderBy: roleOrder,
        select: { id: true, projectAssignments: { where: { projectId }, select: { userId: true } } },
      }),
      tx.projectMember.findMany({
        where: { projectId, user: { isActive: true, deletedAt: null } }, select: { userId: true },
      }),
    ]);
    const allowed = new Set(members.map(({ userId }) => userId));
    return { ok: true, data: roles.map(({ id, projectAssignments }) => {
      const assigned = projectAssignments[0]?.userId;
      return { roleId: id, userId: assigned && allowed.has(assigned) ? assigned : null };
    }) };
  });
}

export function saveProjectRole(
  db: WorkloadWriteDb, actor: TimelineActor, input: { projectId: string; roleId: string; userId: string | null },
): Promise<ActionResult<ProjectRoleDTO>> {
  const { projectId, roleId, userId } = input;
  return inWorkloadTransaction(db, async (tx) => {
    await lockWorkloadSettingsTx(tx);
    await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId} FOR UPDATE`;
    const user = await currentTimelineActor(tx, actor);
    const owner = { kind: "PROJECT" as const, id: projectId };
    if (!user || !("ok" in await assertOwnerAccess(tx, user, owner, "CREATE_TASK"))) return forbidden;
    if (!await tx.workRole.findUnique({ where: { id: roleId, active: true }, select: { id: true } })) return missing;
    if (userId !== null && (typeof userId !== "string" || !await isValidActiveAssignee(tx, owner, userId))) return badMember;

    const where = { projectId_roleId: { projectId, roleId } };
    const old = await tx.projectWorkRole.findUnique({ where, select: { userId: true } });
    if (userId === null) await tx.projectWorkRole.deleteMany({ where: { projectId, roleId } });
    else await tx.projectWorkRole.upsert({
      where, create: { projectId, roleId, userId }, update: { userId },
    });
    await tx.workloadAudit.create({ data: {
      actorId: user.id, kind: "PROJECT_WORK_ROLE_SAVED", entityType: "PROJECT_WORK_ROLE",
      entityId: JSON.stringify([projectId, roleId]), idempotencyKey: "project-work-role:" + randomUUID(),
      before: { projectId, roleId, userId: old?.userId ?? null },
      after: { projectId, roleId, userId },
    } });
    return { ok: true, data: { roleId, userId } };
  });
}
