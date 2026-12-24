import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { assertTaskAccess, isValidAssignee } from "../taskAccess";
import { loadWorkloadProgramForTask } from "./access";
import { mutateWorkloadProgram, type ProgramMutation, type WorkloadWriteDb } from "./programMutation";
import { hasWorkloadPeriodLock } from "./settings";
import { isISODate, todayVN } from "./timelineDates";
import { workloadDate, workloadFailure, workloadId, workloadVersion } from "./validation";

type Selection = { id: string; planningVersion: number; updatedAt: string };
type PlanHandoversInput = ProgramMutation & {
  effectiveOn: string;
  toUserId: string;
  tasks: readonly Selection[];
};
type HandoverOutcome = { taskId: string; status: "PLANNED"; intentId: string } |
  { taskId: string; status: "NOT_SCHEDULABLE"; reason: "SOURCE" | "STALE" | "RECIPIENT" | "CHAIN" };

export function planHandovers(db: WorkloadWriteDb, session: { id: string }, input: PlanHandoversInput) {
  const { tasks } = input;
  if (!isISODate(input.effectiveOn) || input.effectiveOn < todayVN() || !workloadId(input.toUserId) ||
    !Array.isArray(tasks) || !tasks.length || tasks.length > 100 ||
    !tasks.every((task) => task && workloadId(task.id) && (task.planningVersion === 0 || workloadVersion(task.planningVersion)) &&
      typeof task.updatedAt === "string" && Number.isFinite(Date.parse(task.updatedAt))) ||
    new Set(tasks.map((task) => task.id)).size !== tasks.length) return Promise.resolve(workloadFailure.INVALID);
  return mutateWorkloadProgram<{ outcomes: HandoverOutcome[] }>(db, session, input, "PLAN_HANDOVER", "HANDOVERS_PLANNED", async (tx, actor) => {
    const effectiveOn = workloadDate(input.effectiveOn);
    if (await hasWorkloadPeriodLock(tx, effectiveOn, effectiveOn)) return workloadFailure.PERIOD_LOCKED;
    const recipient = await tx.user.findUnique({ where: { id: input.toUserId, isActive: true, deletedAt: null }, select: { id: true } });
    if (!recipient) return workloadFailure.INVALID;
    const ids = tasks.map((task) => task.id).sort();
    await tx.$queryRaw(Prisma.sql`SELECT id FROM "Task" WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`);
    const outcomes: HandoverOutcome[] = [];
    for (const choice of tasks) {
      const taskId = choice.id;
      const edit = await assertTaskAccess(tx, actor, taskId, "EDIT");
      if (!("task" in edit) || (await loadWorkloadProgramForTask(tx, edit.task))?.id !== input.programId) {
        outcomes.push({ taskId, status: "NOT_SCHEDULABLE", reason: "SOURCE" });
        continue;
      }
      const { task } = edit;
      if (task.planningVersion !== choice.planningVersion || task.updatedAt.getTime() !== Date.parse(choice.updatedAt)) {
        outcomes.push({ taskId, status: "NOT_SCHEDULABLE", reason: "STALE" });
        continue;
      }
      if (!await isValidAssignee(tx, task.owner, recipient.id)) {
        outcomes.push({ taskId, status: "NOT_SCHEDULABLE", reason: "RECIPIENT" });
        continue;
      }
      const predecessor = await tx.handoverIntent.findFirst({
        where: { taskId, status: { in: ["PLANNED", "NEEDS_REVIEW"] } }, orderBy: [{ effectiveOn: "desc" }, { id: "asc" }],
      });
      const fromUserId = predecessor ? predecessor.toUserId : task.assigneeId;
      if ((predecessor && (predecessor.status !== "PLANNED" || predecessor.effectiveOn >= effectiveOn)) || fromUserId === recipient.id) {
        outcomes.push({ taskId, status: "NOT_SCHEDULABLE", reason: "CHAIN" });
        continue;
      }
      const idempotencyKey = createHash("sha256").update(JSON.stringify([input.requestKey, taskId])).digest("hex");
      const intent = await tx.handoverIntent.create({ data: {
        taskId, liveTaskId: taskId, fromUserId, toUserId: recipient.id, approvedBy: actor.id,
        expectedOwner: { ...task.owner, planningVersion: task.planningVersion, programId: input.programId },
        expectedAssigneeId: fromUserId, expectedUpdatedAt: task.updatedAt, effectiveOn,
        predecessorId: predecessor?.id, idempotencyKey,
      } });
      outcomes.push({ taskId, status: "PLANNED", intentId: intent.id });
    }
    return { ok: true, value: { before: null, after: outcomes, receipt: { outcomes } } };
  });
}

type CancelHandoverInput = ProgramMutation & { intentId: string; expectedVersion: number; reason: string };

export function cancelHandover(db: WorkloadWriteDb, session: { id: string }, input: CancelHandoverInput) {
  if (!workloadId(input.intentId) || !workloadVersion(input.expectedVersion) ||
    typeof input.reason !== "string" || !input.reason.trim() || input.reason.length > 2_000) {
    return Promise.resolve(workloadFailure.INVALID);
  }
  return mutateWorkloadProgram(db, session, input, "PLAN_HANDOVER", "HANDOVER_CANCELLED", async (tx, actor) => {
    const saved = await tx.handoverIntent.findUnique({ where: { id: input.intentId } });
    if (!saved || saved.version !== input.expectedVersion || !["PLANNED", "NEEDS_REVIEW"].includes(saved.status)) {
      return workloadFailure.STALE;
    }
    await tx.$queryRaw`SELECT id FROM "Task" WHERE id = ${saved.taskId} FOR UPDATE`;
    const edit = await assertTaskAccess(tx, actor, saved.taskId, "EDIT");
    if (!("task" in edit) || (await loadWorkloadProgramForTask(tx, edit.task))?.id !== input.programId) return workloadFailure.FORBIDDEN;
    if (await hasWorkloadPeriodLock(tx, saved.effectiveOn, saved.effectiveOn)) return workloadFailure.PERIOD_LOCKED;
    const cancelled = await tx.handoverIntent.update({
      where: { id: saved.id, version: saved.version }, data: { status: "CANCELLED", version: { increment: 1 } },
    });
    // A queued successor expected the predecessor's assignee transition. Review the chain before applying it.
    const downstream = await tx.handoverIntent.updateMany({
      where: { taskId: saved.taskId, effectiveOn: { gt: saved.effectiveOn }, status: "PLANNED" },
      data: { status: "NEEDS_REVIEW", version: { increment: 1 } },
    });
    const receipt = { id: saved.id, version: cancelled.version, needsReview: downstream.count };
    return { ok: true, value: { before: { status: saved.status }, after: { ...receipt, status: cancelled.status, reason: input.reason.trim() }, receipt } };
  });
}
