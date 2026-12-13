import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { bootstrapTaskPlanRevisionsTx } from "../../lib/workload/revisionBootstrap";
import { saveParticipationSegments } from "../../lib/workload/participations";
import { linkScopeTasks, saveScope } from "../../lib/workload/scopes";
import { addDays, todayVN } from "../../lib/workload/timelineDates";
import { assertWorkloadDatabaseIdentity, createWorkloadTestDb } from "./workloadTestDb";

export async function withWorkloadSupportFixture<T>(
  run: (fixture: Awaited<ReturnType<typeof setupSupportFixture>>) => Promise<T>,
) {
  process.env.WORKLOAD_ENABLED = "true";
  process.env.WORKLOAD_PLANNING_ENABLED = "true";
  const fixture = await setupSupportFixture();
  try {
    return await run(fixture);
  } finally {
    await cleanupWorkloadSupportFixture(fixture);
  }
}

export async function cleanupWorkloadSupportFixture(fixture: Pick<Awaited<ReturnType<typeof setupSupportFixture>>,
  "db" | "ids" | "programId" | "projectId" | "users" | "bootstrapId">) {
  const { db, ids, programId, projectId, users, bootstrapId } = fixture;
  try {
    await db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      const intents = await tx.handoverIntent.findMany({ where: { taskId: { in: ids } },
        select: { id: true }, orderBy: { effectiveOn: "desc" } });
      for (const { id } of intents) await tx.handoverIntent.delete({ where: { id } });
      const drafts = await tx.planningDraft.findMany({ where: { ownerId: { in: users } }, select: { id: true } });
      const draftIds = drafts.map(({ id }) => id);
      const revisions = await tx.taskPlanRevision.findMany({ where: { taskId: { in: ids } }, select: { id: true } });
      await tx.workloadAudit.deleteMany({ where: { actorId: { in: users },
        entityId: { in: [...draftIds, ...revisions.map(({ id }) => id), ...intents.map(({ id }) => id)] } } });
      await tx.draftApproval.deleteMany({ where: { change: { draftId: { in: draftIds } } } });
      await tx.taskPlanRevision.deleteMany({ where: { taskId: { in: ids } } });
      await tx.draftChange.deleteMany({ where: { draftId: { in: draftIds } } });
      await tx.taskPlanProposal.deleteMany({ where: { taskId: { in: ids }, authorId: { in: users } } });
      await tx.planningDraft.deleteMany({ where: { id: { in: draftIds }, ownerId: { in: users } } });
      await tx.taskWorkIntensityInterval.deleteMany({ where: { taskParticipation: { taskId: { in: ids } } } });
      await tx.taskParticipation.deleteMany({ where: { taskId: { in: ids } } });
      const fixtureReviews = await tx.supportReview.findMany({
        where: { decision: { programId }, actorId: { in: users } }, select: { id: true },
      });
      if (fixtureReviews.length) {
        await tx.$executeRaw`ALTER TABLE "SupportReview" DISABLE TRIGGER "SupportReview_append_only"`;
        await tx.supportReview.deleteMany({ where: { id: { in: fixtureReviews.map(({ id }) => id) } } });
        await tx.$executeRaw`ALTER TABLE "SupportReview" ENABLE TRIGGER "SupportReview_append_only"`;
      }
      await tx.supportDecision.deleteMany({ where: { programId } });
      await tx.supportSignal.deleteMany({ where: { programId } });
      await tx.scopeTask.deleteMany({ where: { scope: { programId } } });
      await tx.scopeResponsibility.deleteMany({ where: { scope: { programId } } });
      await tx.workloadScope.deleteMany({ where: { programId } });
      await tx.participationSegment.deleteMany({ where: { participation: { programId } } });
      await tx.workloadParticipation.deleteMany({ where: { programId } });
      await tx.workloadProgramCoordinator.deleteMany({ where: { programId } });
      await tx.sourceBinding.deleteMany({ where: { programId } });
      await tx.workloadAudit.deleteMany({ where: {
        actorId: { in: users },
        OR: [{ entityId: programId }, { kind: "GRANT_SET", entityId: { in: users.map((id) =>
          JSON.stringify(["PROGRAM_COORDINATOR", programId, id])) } }],
      } });
      await tx.workloadProgram.deleteMany({ where: { id: programId, canonicalKey: programId } });
      if (bootstrapId) {
        await tx.taskPlanRevision.deleteMany({ where: { bootstrapRunId: bootstrapId } });
        await tx.revisionBootstrapRun.deleteMany({ where: { id: bootstrapId, sourceCommit: programId } });
      }
      await tx.taskReviewTransition.deleteMany({ where: { taskId: { in: ids } } });
      await tx.task.deleteMany({ where: { id: { in: ids }, projectId } });
      await tx.projectMember.deleteMany({ where: { projectId, userId: { in: users } } });
      await tx.project.deleteMany({ where: { id: projectId } });
      await tx.user.deleteMany({ where: { id: { in: users }, email: { in: users.map((id) => id + "@test.invalid") } } });
    });
  } finally {
    await db.$disconnect();
  }
}

async function setupSupportFixture() {
  const db = await createWorkloadTestDb();
  const [admin, lead, helper, reviewer, programId, projectId] = Array.from({ length: 6 }, () => randomUUID());
  const users = [admin, lead, helper, reviewer];
  const effectiveOn = addDays(todayVN(), 7);
  const before = addDays(effectiveOn, -3);
  const endsOn = addDays(effectiveOn, 10);
  try {
    const created = await db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      await tx.user.createMany({ data: users.map((id) => ({
        id, email: id + "@test.invalid", name: "wl-21 support", role: id === admin ? "ADMIN" : "USER", passwordHash: "unused",
      })) });
      await tx.project.create({ data: { id: projectId, name: "Fixture", ownerId: admin } });
      await tx.projectMember.createMany({ data: [lead, helper].map((userId) => ({ projectId, userId })) });
      await tx.workloadProgram.create({ data: { id: programId, canonicalKey: programId } });
      await tx.sourceBinding.create({ data: { programId, kind: "PROJECT", sourceId: projectId,
        phase: "DELIVERY", layer: "CONFIRMED", effectiveFrom: new Date("2026-01-01") } });
      const tasks = await tx.task.createManyAndReturn({ data: [1, 2].map((n) => ({
        title: "Fixture " + n, projectId, creatorId: admin, assigneeId: lead,
      })) });
      const existing = await tx.revisionBootstrapRun.findFirst({ where: { status: "COMPLETE" } });
      const bootstrapId = existing ? undefined :
        (await bootstrapTaskPlanRevisionsTx(tx, { cutoverAt: new Date(), sourceCommit: programId })).id;
      const primary = await saveParticipationSegments(tx, { id: admin }, {
        programId, expectedProgramVersion: 1, requestKey: randomUUID(), participationId: null, expectedVersion: 0,
        phase: "DELIVERY", assignee: { kind: "PERSON", userId: lead }, requiredLevel: "AM", effectiveOn: before,
        segments: [{ startsOn: before, endsOn, sizingRole: "LEAD", intensity: "HEAVY", adjustmentFactor: 1, adjustmentReason: null }],
      });
      assert.ok(primary.ok);
      const scope = await saveScope(tx, { id: admin }, { programId, expectedProgramVersion: primary.value.programVersion,
        requestKey: randomUUID(), scopeId: null, expectedVersion: 0, title: "Lắp đặt" });
      assert.ok(scope.ok);
      const ids = tasks.map((task) => task.id);
      const linked = await linkScopeTasks(tx, { id: admin }, { programId, expectedProgramVersion: scope.value.programVersion,
        requestKey: randomUUID(), scopeId: scope.value.id, expectedVersion: scope.value.version, taskIds: ids });
      assert.ok(linked.ok);
      return { bootstrapId, tasks, ids, primary: primary.value, scope: linked.value };
    });
    return { db, admin, lead, helper, reviewer, programId, projectId, users, effectiveOn, endsOn, ...created };
  } catch (error) {
    await db.$disconnect();
    throw error;
  }
}
