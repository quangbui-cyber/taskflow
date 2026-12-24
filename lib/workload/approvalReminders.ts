import { Prisma } from "@prisma/client";
import { crmEnabled, workloadPlanningEnabled } from "../features";
import { assertTaskAccess } from "../taskAccess";
import { ARCHIVED_PROJECT_STATUS_KEYS } from "../types";
import { ownerNotificationFields, ownerOrNull, type OwnerColumns } from "../workOwner";
import { inWorkloadTransaction, type WorkloadWriteDb } from "./programMutation";
import { requireWorkloadPlanningReady } from "./revisionBootstrap";
import { getPublishedWorkloadPolicy, lockWorkloadSettingsTx } from "./settings";
import { addDays, diffDays, todayVN } from "./timelineDates";

export const TASK_APPROVAL_WAITING = "TASK_APPROVAL_WAITING";
type Candidate = OwnerColumns & { id: string; reviewCycleId: string | null };
type Tx = Prisma.TransactionClient;
const candidateFields = { id: true, projectId: true, opportunityId: true, clientId: true, reviewCycleId: true } as const;

export async function recordTaskApprovalReminderTx(tx: Tx, candidate: Candidate, asOf: Date, threshold: number) {
  if (!Number.isSafeInteger(threshold) || threshold < 0 || !Number.isFinite(asOf.getTime()) || !candidate.reviewCycleId) return [];
  await tx.$queryRaw`SELECT id FROM "Task" WHERE id = ${candidate.id} FOR UPDATE`;
  const task = await tx.task.findUnique({ where: { id: candidate.id }, include: { project: { select: { status: true } } } });
  if (!task || task.status !== "WAITING_APPROVAL" || !task.reviewStartedAt || task.reviewCycleId !== candidate.reviewCycleId ||
    task.projectId !== candidate.projectId || task.opportunityId !== candidate.opportunityId || task.clientId !== candidate.clientId) return [];
  const elapsed = diffDays(todayVN(task.reviewStartedAt), todayVN(asOf));
  if (elapsed <= threshold) return [];
  const owner = ownerOrNull(task);
  if (!owner || (owner.kind === "PROJECT" && task.project &&
    ARCHIVED_PROJECT_STATUS_KEYS.some((key) => key === task.project?.status)) || (owner.kind !== "PROJECT" && !crmEnabled())) return [];
  const ids = [...new Set([task.assigneeId, task.creatorId].filter((id): id is string => !!id))].sort();
  const actors = await tx.user.findMany({ where: { id: { in: ids }, isActive: true, deletedAt: null }, select: { id: true, role: true } });
  const rows: Prisma.NotificationCreateManyInput[] = [];
  for (const actor of actors) {
    if (!("task" in await assertTaskAccess(tx, actor, task.id, "VIEW"))) continue;
    rows.push({
      userId: actor.id, taskId: task.id, type: TASK_APPROVAL_WAITING,
      dedupeKey: "approval-wait:" + task.id + ":" + task.reviewCycleId + ":" + actor.id,
      message: `Công việc “${task.title}” đã chờ duyệt ${elapsed} ngày.`,
      ...ownerNotificationFields(owner),
    });
  }
  return rows.length ? tx.notification.createManyAndReturn({ data: rows, skipDuplicates: true }) : [];
}

export async function createApprovalWaitReminders(db: WorkloadWriteDb, asOf = new Date()) {
  if (!workloadPlanningEnabled()) return [];
  const ready = await requireWorkloadPlanningReady(db);
  if (!ready.ok) return [];
  const on = todayVN(asOf);
  const policy = await getPublishedWorkloadPolicy(db, on);
  const configured = policy?.payload.approvalWaitDays;
  if (configured === null || configured === undefined) return [];
  const cutoff = new Date(addDays(on, -configured) + "T00:00:00+07:00");
  const where: Prisma.TaskWhereInput = {
    status: "WAITING_APPROVAL", reviewCycleId: { not: null }, reviewStartedAt: { lt: cutoff },
    ...(!crmEnabled() ? { projectId: { not: null } } : {}),
  };
  const reminders = [];
  let after: string | undefined;
  for (;;) {
    const candidates = await db.task.findMany({ where: { ...where, ...(after ? { id: { gt: after } } : {}) },
      orderBy: { id: "asc" }, take: 100, select: candidateFields });
    if (!candidates.length) break;
    for (const candidate of candidates) {
      const rows = await inWorkloadTransaction(db, async (tx) => {
        await lockWorkloadSettingsTx(tx);
        const current = await getPublishedWorkloadPolicy(tx, on);
        const threshold = current?.payload.approvalWaitDays;
        return threshold === null || threshold === undefined ? [] : recordTaskApprovalReminderTx(tx, candidate, asOf, threshold);
      });
      reminders.push(...rows);
    }
    after = candidates.at(-1)?.id;
  }
  return reminders;
}
