import type { Prisma } from "@prisma/client";
import { workloadEnabled, workloadPlanningEnabled } from "../features";
import { assertOwnerAccess, assertTaskAccess } from "../taskAccess";

export type TimelineTx = Prisma.TransactionClient;
export type TimelineActor = { id: string };

export async function currentTimelineActor(tx: TimelineTx, actor: TimelineActor) {
  if (!workloadEnabled()) return null;
  return tx.user.findFirst({
    where: { id: actor.id, isActive: true, deletedAt: null },
    select: { id: true, role: true },
  });
}

export function stageADirectWritesEnabled() {
  return workloadEnabled() && !workloadPlanningEnabled();
}

export async function projectTimelineAccess(
  tx: TimelineTx, actor: TimelineActor, projectId: string, write: boolean | "GROUPS" = false,
) {
  // Giai đoạn chỉ phân nhóm, không đổi lịch: vẫn ghi thẳng khi kế hoạch phải qua duyệt.
  if (write === true && !stageADirectWritesEnabled()) return null;
  const current = await currentTimelineActor(tx, actor);
  if (!current) return null;
  const owner = { kind: "PROJECT" as const, id: projectId };
  const allowed = await assertOwnerAccess(tx, current, owner, write ? "CREATE_TASK" : "VIEW");
  if (!("ok" in allowed)) return null;
  if (write) {
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Project" WHERE id = ${projectId} FOR UPDATE`;
    if (!locked.length) return null;
    const fresh = await currentTimelineActor(tx, actor);
    if (!fresh || !("ok" in await assertOwnerAccess(tx, fresh, owner, "CREATE_TASK"))) return null;
    return fresh;
  }
  return current;
}

export async function projectTaskAccess(tx: TimelineTx, actor: TimelineActor, taskId: string, write: boolean) {
  if (write && !stageADirectWritesEnabled()) return null;
  const user = await currentTimelineActor(tx, actor);
  if (!user) return null;
  const result = await assertTaskAccess(tx, user, taskId, write ? "EDIT" : "VIEW");
  return "task" in result && result.task.projectId ? result.task : null;
}
