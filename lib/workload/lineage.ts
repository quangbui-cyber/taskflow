import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { workloadEnabled } from "../features";
import { addDays, todayVN } from "./timelineDates";
import { workloadDate, workloadDay } from "./validation";

type Source = { kind: "PROJECT" | "OPPORTUNITY" | "EXPECTED_EVENT"; sourceId: string };
type Transition = "WIN" | "LEGACY_APPLY" | "LEGACY_ROLLBACK" | "CLOSE";
type Input = {
  transition: Transition; opportunityId: string; projectId?: string; eventId?: string | null;
  taskIds: readonly string[]; at: Date; actorId?: string; legacyRecordId?: string;
};

/** The CRM migration can run against a schema predating the Phase 18 tables. */
export async function workloadLineageAvailable(tx: Prisma.TransactionClient) {
  if (!workloadEnabled()) return false;
  const [found] = await tx.$queryRaw<{ ready: boolean }[]>`
    SELECT to_regclass('"WorkloadProgram"') IS NOT NULL AND to_regclass('"SourceBinding"') IS NOT NULL AS ready`;
  return found?.ready ?? false;
}

export async function reconcileWorkloadLineageTx(tx: Prisma.TransactionClient, input: Input) {
  if (!await workloadLineageAvailable(tx)) return null;
  const opportunity = await tx.opportunity.findUnique({ where: { id: input.opportunityId },
    select: { expectedEventId: true, responsibleTeamId: true, createdAt: true } });
  const eventId = input.eventId ?? opportunity?.expectedEventId;
  const sources: Source[] = [{ kind: "OPPORTUNITY", sourceId: input.opportunityId }];
  if (input.projectId) sources.push({ kind: "PROJECT", sourceId: input.projectId });
  if (eventId) sources.push({ kind: "EXPECTED_EVENT", sourceId: eventId });
  const date = todayVN(input.at);
  const effectiveFrom = workloadDate(date);
  const prior = await tx.sourceBinding.findMany({ where: { OR: sources }, orderBy: [{ programId: "asc" }, { id: "asc" }] });
  const canonicalIds = [...new Set(prior.map(({ programId }) => programId))];
  if (canonicalIds.length > 1) throw new Error("Các nguồn đang thuộc nhiều chương trình Điều phối. Cần rà lại liên kết.");
  if (!canonicalIds.length && input.transition === "CLOSE") return null;
  const canonicalKey = "crm:" + (eventId ?? input.opportunityId);
  if (canonicalIds.length) await tx.$queryRaw`SELECT id FROM "WorkloadProgram" WHERE id = ${canonicalIds[0]} FOR UPDATE`;
  const canonical = canonicalIds.length ? await tx.workloadProgram.findUniqueOrThrow({ where: { id: canonicalIds[0] } })
    : await tx.workloadProgram.upsert({ where: { canonicalKey }, update: {}, create: { canonicalKey, teamId: opportunity?.responsibleTeamId } });
  await tx.$queryRaw`SELECT id FROM "SourceBinding" WHERE "programId" = ${canonical.id} ORDER BY id FOR UPDATE`;
  const known = await tx.sourceBinding.findMany({ where: { programId: canonical.id, OR: sources },
    orderBy: [{ effectiveFrom: "asc" }, { id: "asc" }] });
  const project = sources.find(({ kind }) => kind === "PROJECT");
  const target = input.transition === "CLOSE" ? null
    : input.transition === "LEGACY_APPLY" ? sources[0] : project;
  if (target === undefined) throw new Error("Thiếu nguồn đích Điều phối.");
  const phase = input.transition === "WIN" ? "DELIVERY" : "BIDDING";
  const layer = input.transition === "WIN" ? "CONFIRMED" : "BIDDING";
  const belongsToTarget = (row: typeof known[number]) => target && row.kind === target.kind && row.sourceId === target.sourceId &&
    row.phase === phase && row.layer === layer;
  const changed: string[] = [];
  for (const row of known) {
    if (belongsToTarget(row) || (row.effectiveTo && row.effectiveTo < effectiveFrom)) continue;
    if (input.transition === "CLOSE" && row.kind === "PROJECT" && row.layer === "CONFIRMED") continue;
    if (row.effectiveFrom >= effectiveFrom) {
      await tx.sourceBinding.delete({ where: { id: row.id, version: row.version } });
    } else {
      await tx.sourceBinding.update({ where: { id: row.id, version: row.version },
        data: { effectiveTo: workloadDate(addDays(date, -1)), version: { increment: 1 } } });
    }
    changed.push(row.id);
  }

  if (target && !known.some((row) => belongsToTarget(row) && row.effectiveFrom <= effectiveFrom &&
    (!row.effectiveTo || row.effectiveTo >= effectiveFrom))) {
    const future = known.find((row) => belongsToTarget(row) && row.effectiveFrom > effectiveFrom);
    const created = await tx.sourceBinding.create({ data: { ...target, programId: canonical.id, phase, layer, effectiveFrom,
      effectiveTo: future ? workloadDate(addDays(workloadDay(future.effectiveFrom), -1)) : null } });
    changed.push(created.id);
  }
  if (input.transition === "WIN" && opportunity && todayVN(opportunity.createdAt) < date &&
    !known.some((row) => row.phase === "BIDDING" && row.effectiveFrom < effectiveFrom)) {
    const historical = await tx.sourceBinding.create({ data: { ...sources[0], programId: canonical.id,
      phase: "BIDDING", layer: "BIDDING", effectiveFrom: workloadDate(todayVN(opportunity.createdAt)),
      effectiveTo: workloadDate(addDays(date, -1)) } });
    changed.push(historical.id);
  }

  const [planning] = await tx.$queryRaw<{ ready: boolean }[]>`
    SELECT to_regclass('"ScopeTask"') IS NOT NULL AND to_regclass('"HandoverIntent"') IS NOT NULL AND
      to_regclass('"TaskPlanRevision"') IS NOT NULL AND to_regclass('"TaskPlanProposal"') IS NOT NULL AND
      to_regclass('"DraftChange"') IS NOT NULL AS ready`;
  const tasks = [...new Set(input.taskIds)].sort();
  let scopeLinks = 0;
  let review = 0;
  if (planning?.ready && tasks.length) {
    const where = { taskId: { in: tasks } };
    if (target) {
      const scopeRows = await tx.scopeTask.findMany({ where, orderBy: { id: "asc" }, select: { id: true, version: true, taskId: true, sourceSnapshot: true } });
      for (const row of scopeRows) {
        const previous = row.sourceSnapshot as { kind?: string; sourceId?: string } | null;
        if (previous?.kind === target.kind && previous.sourceId === target.sourceId) continue;
        await tx.scopeTask.update({ where: { id: row.id, version: row.version }, data: {
          version: { increment: 1 }, sourceSnapshot: { taskId: row.taskId, ...target },
        } });
        scopeLinks++;
      }
    }
    review += (await tx.handoverIntent.updateMany({ where: { ...where, status: "PLANNED" }, data: { status: "NEEDS_REVIEW", version: { increment: 1 } } })).count;
    review += (await tx.taskPlanProposal.updateMany({ where: { ...where, status: "PENDING" }, data: { status: "CONFLICT", version: { increment: 1 } } })).count;
    review += (await tx.draftChange.updateMany({ where: { ...where, status: "PENDING" }, data: { status: "CONFLICT", version: { increment: 1 } } })).count;
    review += (await tx.taskPlanRevision.updateMany({ where: { ...where, status: "APPROVED_FUTURE" }, data: { status: "NEEDS_REVIEW", version: { increment: 1 } } })).count;
  }

  const snapshot = { programId: canonical.id, date, changedBindings: changed, scopeLinks, review, legacyRecordId: input.legacyRecordId ?? null };
  if (changed.length || scopeLinks || review) {
    await tx.workloadProgram.update({ where: { id: canonical.id, version: canonical.version }, data: { version: { increment: 1 } } });
    if (input.actorId) {
      const idempotencyKey = createHash("sha256").update(JSON.stringify([input.transition, input.opportunityId, input.projectId ?? null, date])).digest("hex");
      if (!await tx.workloadAudit.findUnique({ where: { idempotencyKey }, select: { id: true } })) await tx.workloadAudit.create({
        data: { actorId: input.actorId, kind: "CRM_LINEAGE_" + input.transition, entityType: "WORKLOAD_PROGRAM",
          entityId: canonical.id, idempotencyKey, before: { bindings: known.map(({ id, version }) => ({ id, version })) },
          after: snapshot },
      });
    }
  }
  return snapshot;
}
