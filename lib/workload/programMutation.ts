import { createHash } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { requireWorkloadPlanningActor } from "./access";
import { workloadCan, type WorkloadAction, type WorkloadActor } from "./policy";
import { lockWorkloadSettingsTx } from "./settings";
import { workloadFailure, workloadId, workloadVersion } from "./validation";

export type WorkloadWriteDb = PrismaClient | Prisma.TransactionClient;
export type ProgramMutation = { programId: string; expectedProgramVersion: number; requestKey: string };
export type WorkloadMutationFailure = typeof workloadFailure[keyof typeof workloadFailure] |
  { ok: false; code: "BOOTSTRAP_REQUIRED"; message: string };
export type WorkloadMutationResult<T> = { ok: true; value: T } | WorkloadMutationFailure;
type AuditState = Prisma.InputJsonValue | null;
type Receipt = Prisma.InputJsonObject;

export function inWorkloadTransaction<T>(db: WorkloadWriteDb, run: (tx: Prisma.TransactionClient) => Promise<T>) {
  return "$transaction" in db ? db.$transaction(run) : run(db);
}

export function mutateWorkloadProgram<T extends Receipt>(
  db: WorkloadWriteDb,
  session: { id: string },
  input: ProgramMutation,
  action: WorkloadAction,
  kind: string,
  apply: (tx: Prisma.TransactionClient, actor: WorkloadActor, programVersion: number) =>
    Promise<WorkloadMutationResult<{ before: AuditState; after: AuditState; receipt: T; versionAfterWrites?: number }>>,
): Promise<WorkloadMutationResult<T & { programVersion: number }>> {
  if (!workloadId(input.programId) || !workloadId(input.requestKey) || !workloadVersion(input.expectedProgramVersion)) {
    return Promise.resolve(workloadFailure.INVALID);
  }
  return inWorkloadTransaction(db, async (tx) => {
    const initial = await requireWorkloadPlanningActor(tx, session);
    if (!initial.ok) return initial;
    await lockWorkloadSettingsTx(tx);
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${session.id} FOR SHARE`;
    const access = await requireWorkloadPlanningActor(tx, session);
    if (!access.ok) return access;
    const { actor } = access;
    await tx.$queryRaw`SELECT id FROM "WorkloadProgram" WHERE id = ${input.programId} FOR UPDATE`;
    const program = await tx.workloadProgram.findUnique({ where: { id: input.programId } });
    if (!program || !workloadCan(true, actor, action, { programId: program.id, teamId: program.teamId, assigneeUserId: null })) {
      return workloadFailure.FORBIDDEN;
    }

    const requestHash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
    const prior = await tx.workloadAudit.findUnique({ where: { idempotencyKey: input.requestKey } });
    if (prior) {
      const saved = prior.after;
      if (prior.actorId !== actor.id || prior.entityId !== program.id || prior.kind !== kind ||
        !saved || typeof saved !== "object" || Array.isArray(saved) || saved.requestHash !== requestHash ||
        !saved.receipt || typeof saved.receipt !== "object" || Array.isArray(saved.receipt)) return workloadFailure.STALE;
      return { ok: true, value: saved.receipt as T & { programVersion: number } };
    }
    if (program.version !== input.expectedProgramVersion) return workloadFailure.STALE;
    const result = await apply(tx, actor, program.version);
    if (!result.ok) return result;

    const { before, after, receipt, versionAfterWrites = program.version } = result.value;
    const updated = await tx.workloadProgram.update({
      where: { id: program.id, version: versionAfterWrites }, data: { version: { increment: 1 } }, select: { version: true },
    });
    const value = { ...receipt, programVersion: updated.version };
    await tx.workloadAudit.create({ data: {
      actorId: actor.id, kind, entityType: "WORKLOAD_PROGRAM", entityId: program.id, idempotencyKey: input.requestKey,
      before: before ?? Prisma.JsonNull, after: { state: after, receipt: value, requestHash },
    } });
    return { ok: true, value };
  });
}
