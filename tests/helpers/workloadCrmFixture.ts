import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { cleanupCrmFixture, seedCrmFixture } from "./crmTestDb";
import { assertWorkloadDatabaseIdentity, createWorkloadTestDb } from "./workloadTestDb";

type Fixture = Awaited<ReturnType<typeof seedCrmFixture>>;
type TestCase = Fixture & { db: Awaited<ReturnType<typeof createWorkloadTestDb>>; prefix: string; programId: string };
export async function withWorkloadCrmFixture(run: (f: TestCase) => Promise<void>) {
  const db = await createWorkloadTestDb();
  const prefix = "wl37-" + randomUUID();
  const programId = randomUUID();
  const flags = ["WORKLOAD_ENABLED", "WORKLOAD_PLANNING_ENABLED", "CRM_ENABLED"] as const;
  const original = flags.map((flag) => process.env[flag]);
  flags.forEach((flag) => { process.env[flag] = "true"; });
  try {
    const f = await seedCrmFixture(db, prefix);
    try {
      await run({ ...f, db, prefix, programId });
    } finally {
      const actorIds = [f.admin.id, f.assignee.id, f.manager.id, f.outsider.id, f.pic.id];
      await db.$transaction(async (tx) => {
        await assertWorkloadDatabaseIdentity(tx);
        const ids = (await tx.task.findMany({ where: { creatorId: { in: actorIds } }, select: { id: true } })).map(({ id }) => id);
        const planIds = (await tx.demandPlanRow.findMany({ where: { teamId: f.team.id }, select: { id: true } })).map(({ id }) => id);
        await tx.handoverIntent.deleteMany({ where: { taskId: { in: ids } } });
        await tx.taskPlanProposal.deleteMany({ where: { taskId: { in: ids } } });
        await tx.scopeTask.deleteMany({ where: { scope: { programId } } });
        await tx.workloadScope.deleteMany({ where: { programId } });
        await tx.workloadAudit.deleteMany({ where: { actorId: { in: actorIds }, entityId: { in: [programId, ...planIds] } } });
        await tx.demandPlanRow.deleteMany({ where: { teamId: f.team.id, id: { in: planIds } } });
        await tx.sourceBinding.deleteMany({ where: { programId } });
        await tx.workloadProgram.deleteMany({ where: { id: programId, canonicalKey: programId } });
        const batches = await tx.crmMigrationBatch.findMany({ where: { actorName: prefix }, select: { id: true } });
        const batchIds = batches.map(({ id }) => id);
        await tx.crmMigrationRecord.deleteMany({ where: { batchId: { in: batchIds } } });
        await tx.crmMigrationBatch.deleteMany({ where: { id: { in: batchIds }, actorName: prefix } });
      });
    }
  } finally {
    flags.forEach((flag, i) => {
      const value = original[i];
      if (value === undefined) delete process.env[flag];
      else process.env[flag] = value;
    });
    try { await cleanupCrmFixture(db, prefix); } finally { await db.$disconnect(); }
  }
}

/** Remove the projection created by the native Win fixture when Stage A runs with Workload enabled. */
export async function cleanupIsolatedCrmWinProjection(db: PrismaClient, fixture: {
  opportunityId: string; teamId: string; actorId: string;
}) {
  await db.$transaction(async (tx) => {
    await assertWorkloadDatabaseIdentity(tx);
    const canonicalKey = "crm:" + fixture.opportunityId;
    const projected = await tx.workloadProgram.findUnique({ where: { canonicalKey }, include: {
      bindings: { select: { id: true, sourceId: true, kind: true } },
    } });
    if (!projected) return;
    const opportunity = await tx.opportunity.findUniqueOrThrow({ where: { id: fixture.opportunityId }, select: {
      responsibleTeamId: true, project: { select: { id: true } },
    } });
    if (projected.teamId !== fixture.teamId || opportunity.responsibleTeamId !== fixture.teamId ||
      projected.bindings.some(({ kind, sourceId }) => !(
        kind === "OPPORTUNITY" && sourceId === fixture.opportunityId || kind === "PROJECT" && sourceId === opportunity.project?.id
      ))) throw new Error("Workload Win projection escapes the CRM fixture");

    await tx.workloadAudit.deleteMany({ where: { entityId: projected.id, actorId: fixture.actorId, kind: "CRM_LINEAGE_WIN" } });
    await tx.sourceBinding.deleteMany({ where: { programId: projected.id, id: { in: projected.bindings.map(({ id }) => id) } } });
    await tx.workloadProgram.delete({ where: { id: projected.id, teamId: fixture.teamId, canonicalKey } });
  });
}
