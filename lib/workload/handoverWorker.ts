import { createHash } from "node:crypto";
import { Prisma, type HandoverIntent } from "@prisma/client";
import { workloadPlanningEnabled } from "../features";
import { assertTaskAccess, isValidActiveAssignee } from "../taskAccess";
import { ownerOrNull } from "../workOwner";
import { loadWorkloadActorFrom, loadWorkloadProgramForTask } from "./access";
import { workloadCan } from "./policy";
import { inWorkloadTransaction, type WorkloadWriteDb } from "./programMutation";
import { recordNativeTaskPlanRevisionTx, requireWorkloadPlanningReady } from "./revisionBootstrap";
import { hasWorkloadPeriodLock, lockWorkloadSettingsTx } from "./settings";
import { todayVN } from "./timelineDates";
import { workloadDate, workloadDay } from "./validation";

export type WorkloadWorkerOptions = { now?: Date; batchSize?: number };

export function workloadWorkerInput({ now = new Date(), batchSize = 25 }: WorkloadWorkerOptions) {
  if (!Number.isFinite(now.getTime()) || !Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100) {
    throw new Error("Invalid Workload worker clock or batch size");
  }
  return { now, date: workloadDate(todayVN(now)), batchSize };
}

const jsonObject = (value: Prisma.JsonValue | undefined) =>
  value && typeof value === "object" && !Array.isArray(value) ? value : null;
const auditKey = (id: string) => "handover:" + createHash("sha256").update(id).digest("hex");

async function applyHandoverTx(tx: Prisma.TransactionClient, id: string, date: Date) {
  const intent = await tx.handoverIntent.findUniqueOrThrow({ where: { id }, include: {
    predecessor: { select: { id: true, taskId: true, status: true, toUserId: true } },
    originProposal: { select: { authorId: true, taskId: true, status: true } },
  } });
  const audit = (kind: string, after: Prisma.InputJsonObject) => tx.workloadAudit.create({ data: {
    actorId: intent.approvedBy, entityType: "HANDOVER_INTENT", entityId: id, kind, idempotencyKey: auditKey(id),
    before: { status: intent.status, assigneeId: intent.fromUserId }, after,
  } });
  const finish = (status: "APPLIED" | "NEEDS_REVIEW") => tx.handoverIntent.update({
    where: { id, status: "PLANNED", version: intent.version },
    data: { status, version: { increment: 1 } },
  });
  const review = async (reason: string) => {
    await finish("NEEDS_REVIEW");
    await audit("HANDOVER_NEEDS_REVIEW", { status: "NEEDS_REVIEW", reason });
    return "needsReview" as const;
  };

  const { predecessor, originProposal } = intent;
  const expected = jsonObject(intent.expectedOwner);
  let expectedVersion = expected?.planningVersion;
  if (predecessor) {
    if (predecessor.status === "PLANNED") return "deferred" as const;
    if (predecessor.status !== "APPLIED" || predecessor.taskId !== intent.taskId || predecessor.toUserId !== intent.fromUserId) {
      return review("PREDECESSOR_CHANGED");
    }
    const previous = await tx.workloadAudit.findUnique({ where: { idempotencyKey: auditKey(predecessor.id) } });
    const state = jsonObject(previous?.after);
    if (previous?.kind !== "HANDOVER_APPLIED" || typeof state?.taskUpdatedAt !== "string") return review("PREDECESSOR_CHANGED");
    expectedVersion = state.planningVersion;
  }

  if (intent.originAuthorId === intent.approvedBy || (intent.originProposalId && (!originProposal ||
    originProposal.authorId !== intent.originAuthorId || originProposal.taskId !== intent.taskId ||
    originProposal.status !== "APPROVED"))) return review("AUTHOR_CHANGED");

  const task = await tx.task.findUnique({ where: { id: intent.taskId } });
  const owner = task && ownerOrNull(task);
  // So các trường bàn giao phụ thuộc (nguồn, người nhận việc, phiên bản kế hoạch), không so updatedAt:
  // đổi trạng thái, tiêu đề hay kéo cột trong lúc chờ ngày hiệu lực không làm hỏng bàn giao.
  if (!task || !owner || !intent.liveTaskId || owner.kind !== expected?.kind || owner.id !== expected?.id ||
    task.assigneeId !== intent.expectedAssigneeId || task.assigneeId !== intent.fromUserId ||
    (expectedVersion !== undefined && task.planningVersion !== expectedVersion)) return review("SOURCE_CHANGED");
  const actor = await loadWorkloadActorFrom(tx, { id: intent.approvedBy });
  const program = await loadWorkloadProgramForTask(tx, task);
  if (!program || (expected?.programId !== undefined && expected.programId !== program.id)) return review("SOURCE_CHANGED");
  if (!actor || !workloadCan(true, actor, "PLAN_HANDOVER", { programId: program.id, teamId: program.teamId,
    assigneeUserId: task.assigneeId }) || !("task" in await assertTaskAccess(tx, actor, task.id, "EDIT"))) {
    return review("APPROVER_REVOKED");
  }
  if (!await isValidActiveAssignee(tx, owner, intent.toUserId)) return review("RECIPIENT_CHANGED");
  const through = task.plannedEndOn && task.plannedEndOn > date ? task.plannedEndOn : date;
  if (await hasWorkloadPeriodLock(tx, intent.effectiveOn, through)) return review("PERIOD_LOCKED");
  const baseline = await tx.taskPlanRevision.findFirst({ where: { taskId: task.id, status: "APPLIED", validTo: null },
    select: { validFrom: true } });
  if (!baseline?.validFrom || baseline.validFrom > intent.effectiveOn || !(await requireWorkloadPlanningReady(tx)).ok) {
    return review("BASELINE_MISSING");
  }

  const saved = await tx.task.update({ where: { id: task.id, updatedAt: task.updatedAt, planningVersion: task.planningVersion },
    data: { assigneeId: intent.toUserId, planningVersion: { increment: 1 },
      updatedAt: new Date(Math.max(Date.now(), task.updatedAt.getTime() + 1)) } });
  await recordNativeTaskPlanRevisionTx(tx, saved, workloadDay(intent.effectiveOn));
  await finish("APPLIED");
  await audit("HANDOVER_APPLIED", { status: "APPLIED", assigneeId: saved.assigneeId, on: workloadDay(intent.effectiveOn),
    taskUpdatedAt: saved.updatedAt.toISOString(), planningVersion: saved.planningVersion });
  return "applied" as const;
}

export async function applyDueHandovers(db: WorkloadWriteDb, options: WorkloadWorkerOptions = {}) {
  const { date, batchSize } = workloadWorkerInput(options);
  const counts = { applied: 0, needsReview: 0, deferred: 0 };
  // Cùng điều kiện với worker kích hoạt lịch: chưa bật hoặc chưa bootstrap thì để nguyên PLANNED.
  if (!workloadPlanningEnabled() || !(await requireWorkloadPlanningReady(db)).ok) return counts;
  const candidates = await db.handoverIntent.findMany({ where: { status: "PLANNED", effectiveOn: { lte: date } },
    select: { id: true, taskId: true, approvedBy: true, toUserId: true },
    orderBy: [{ effectiveOn: "asc" }, { taskId: "asc" }, { id: "asc" }], take: batchSize });
  for (const candidate of candidates) {
    const outcome = await inWorkloadTransaction(db, async (tx) => {
      await lockWorkloadSettingsTx(tx);
      // Follow the same User → Task → intent lock order used for planning and cancellation.
      await tx.$queryRaw(Prisma.sql`SELECT id FROM "User" WHERE id IN (${Prisma.join([candidate.approvedBy, candidate.toUserId])})
        ORDER BY id FOR SHARE`);
      await tx.$queryRaw`SELECT id FROM "Task" WHERE id = ${candidate.taskId} FOR UPDATE`;
      const [claimed] = await tx.$queryRaw<Pick<HandoverIntent, "id">[]>`
        SELECT id FROM "HandoverIntent" WHERE id = ${candidate.id} AND status = 'PLANNED'
          AND "effectiveOn" <= ${date} FOR UPDATE SKIP LOCKED
      `;
      return claimed ? applyHandoverTx(tx, claimed.id, date) : "deferred";
    });
    counts[outcome]++;
  }
  return counts;
}
