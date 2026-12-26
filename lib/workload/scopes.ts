import { Prisma } from "@prisma/client";
import { assertTaskAccess } from "../taskAccess";
import { loadWorkloadProgramForTask } from "./access";
import { mutateWorkloadProgram, type ProgramMutation, type WorkloadWriteDb } from "./programMutation";
import { hasWorkloadPeriodLock } from "./settings";
import { addDays, isISODate } from "./timelineDates";
import type { WorkloadInterval, WorkloadResponsibilityKind } from "./types";
import { workloadDate, workloadDay, workloadFailure, workloadId, workloadInterval, workloadVersion } from "./validation";

type Responsibility = WorkloadInterval & {
  participationId: string; kind: WorkloadResponsibilityKind; description?: string | null;
};
type SaveScopeInput = ProgramMutation & { scopeId: string | null; expectedVersion: number; title: string } & (
  { effectiveOn: string; responsibilities: readonly Responsibility[] } |
  { effectiveOn?: never; responsibilities?: never }
);

function validResponsibilities(rows: readonly Responsibility[], effectiveOn: string) {
  if (!Array.isArray(rows) || rows.length > 200 || !isISODate(effectiveOn)) return false;
  const endByKind = new Map<string, string>();
  for (const row of [...rows].sort((a, b) => (a?.startsOn ?? "").localeCompare(b?.startsOn ?? ""))) {
    if (!workloadInterval(row) || row.startsOn < effectiveOn || !workloadId(row.participationId) ||
      !["EXECUTE", "COORDINATE", "REVIEW"].includes(row.kind) ||
      (row.description != null && (typeof row.description !== "string" || row.description.length > 2_000))) return false;
    const key = row.participationId + ":" + row.kind;
    const end = endByKind.get(key);
    if (end && end >= row.startsOn) return false;
    endByKind.set(key, row.endsOn);
  }
  return true;
}

export function saveScope(db: WorkloadWriteDb, session: { id: string }, input: SaveScopeInput) {
  const { scopeId, expectedVersion, responsibilities, effectiveOn } = input;
  if (typeof input.title !== "string" || !input.title.trim() || input.title.length > 240 ||
    (scopeId === null ? expectedVersion !== 0 : !workloadId(scopeId) || !workloadVersion(expectedVersion)) ||
    (responsibilities !== undefined && !validResponsibilities(responsibilities, effectiveOn))) {
    return Promise.resolve(workloadFailure.INVALID);
  }
  return mutateWorkloadProgram(db, session, input, "MANAGE_SCOPE", "SCOPE_SAVED", async (tx) => {
    const prior = scopeId ? await tx.workloadScope.findUnique({ where: { id: scopeId, programId: input.programId } }) : null;
    if (scopeId && (!prior || prior.version !== expectedVersion)) return workloadFailure.STALE;
    const from = effectiveOn ? workloadDate(effectiveOn) : null;
    if (responsibilities && from) {
      const ids = [...new Set(responsibilities.map((row) => row.participationId))];
      if (await tx.workloadParticipation.count({ where: { id: { in: ids }, programId: input.programId } }) !== ids.length) {
        return workloadFailure.INVALID;
      }
      const lastNewEnd = responsibilities.map((row) => row.endsOn).sort().at(-1);
      const lastOld = prior ? await tx.scopeResponsibility.findFirst({
        where: { scopeId: prior.id, endsOn: { gte: from } }, orderBy: { endsOn: "desc" }, select: { endsOn: true },
      }) : null;
      const until = [lastNewEnd, lastOld ? workloadDay(lastOld.endsOn) : undefined].filter(Boolean).sort().at(-1);
      if (until && await hasWorkloadPeriodLock(tx, from, workloadDate(until))) return workloadFailure.PERIOD_LOCKED;
    }
    const title = input.title.trim();
    const row = prior
      ? await tx.workloadScope.update({ where: { id: prior.id, version: expectedVersion }, data: { title, version: { increment: 1 } } })
      : await tx.workloadScope.create({ data: { programId: input.programId, title } });
    if (responsibilities && from && effectiveOn) {
      await tx.scopeResponsibility.updateMany({
        where: { scopeId: row.id, startsOn: { lt: from }, endsOn: { gte: from } },
        data: { endsOn: workloadDate(addDays(effectiveOn, -1)), version: { increment: 1 } },
      });
      await tx.scopeResponsibility.deleteMany({ where: { scopeId: row.id, startsOn: { gte: from } } });
      if (responsibilities.length) await tx.scopeResponsibility.createMany({ data: responsibilities.map((item) => ({
        scopeId: row.id, participationId: item.participationId, kind: item.kind, description: item.description?.trim() || null,
        startsOn: workloadDate(item.startsOn), endsOn: workloadDate(item.endsOn),
      })) });
    }
    const after = { ...row, ...(responsibilities ? { effectiveOn, responsibilities: responsibilities.map((item) => ({
      ...item, description: item.description?.trim() || null,
    })) } : {}) };
    return { ok: true, value: { before: prior, after, receipt: { id: row.id, version: row.version } } };
  });
}

type ScopeLinksInput = ProgramMutation & { scopeId: string; expectedVersion: number; taskIds: readonly string[] };

export function linkScopeTasks(db: WorkloadWriteDb, session: { id: string }, input: ScopeLinksInput) {
  const { scopeId, taskIds } = input;
  if (!workloadId(scopeId) || !workloadVersion(input.expectedVersion) || !Array.isArray(taskIds) ||
    !taskIds.length || taskIds.length > 100 || !taskIds.every(workloadId) || new Set(taskIds).size !== taskIds.length) {
    return Promise.resolve(workloadFailure.INVALID);
  }
  return mutateWorkloadProgram(db, session, input, "MANAGE_SCOPE", "SCOPE_TASKS_LINKED", async (tx, actor) => {
    const scope = await tx.workloadScope.findUnique({ where: { id: scopeId, programId: input.programId } });
    if (!scope || scope.version !== input.expectedVersion) return workloadFailure.STALE;
    const lockIds = [...taskIds].sort();
    await tx.$queryRaw(Prisma.sql`SELECT id FROM "Task" WHERE id IN (${Prisma.join(lockIds)}) ORDER BY id FOR UPDATE`);
    const rows = [];
    for (const taskId of lockIds) {
      const native = await assertTaskAccess(tx, actor, taskId, "VIEW");
      if (!("task" in native) || (await loadWorkloadProgramForTask(tx, native.task))?.id !== input.programId) {
        return workloadFailure.FORBIDDEN;
      }
      rows.push({ scopeId, taskId, sourceSnapshot: { taskId, kind: native.task.owner.kind, sourceId: native.task.owner.id } });
    }
    const before = await tx.scopeTask.findMany({ where: { scopeId }, select: { taskId: true }, orderBy: { id: "asc" } });
    await tx.scopeTask.createMany({ data: rows, skipDuplicates: true });
    const updated = await tx.workloadScope.update({
      where: { id: scopeId, version: input.expectedVersion }, data: { version: { increment: 1 } },
    });
    return { ok: true, value: { before, after: rows, receipt: { id: updated.id, version: updated.version } } };
  });
}

export function workloadScopeTaskState(tasks: readonly { status: string | null }[]): "UNLINKED" | "DONE" | "OPEN" {
  if (!tasks.length) return "UNLINKED";
  return tasks.every((task) => task.status === "DONE") ? "DONE" : "OPEN";
}
