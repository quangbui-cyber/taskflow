import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { authorizeWorkloadTaskPlan, loadWorkloadActorFrom, requireWorkloadPlanningActor } from "../lib/workload/access";
import { workloadCan } from "../lib/workload/policy";
import { bootstrapTaskPlanRevisionsTx } from "../lib/workload/revisionBootstrap";
import { assertWorkloadDatabaseIdentity, createWorkloadTestDb, workloadFixtureFingerprint } from "./helpers/workloadTestDb";

test("current grants and native Task access gate Stage B submissions and approvals", async (t) => {
  const savedFlags = [process.env.WORKLOAD_ENABLED, process.env.WORKLOAD_PLANNING_ENABLED];
  t.after(() => {
    for (const [index, key] of ["WORKLOAD_ENABLED", "WORKLOAD_PLANNING_ENABLED"].entries()) {
      const value = savedFlags[index];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.WORKLOAD_ENABLED = "true";
  process.env.WORKLOAD_PLANNING_ENABLED = "true";
  const db = await createWorkloadTestDb();
  const [author, participant, outsider, manager, inactive, projectId, taskId, teamId, programId, noBindingId] =
    Array.from({ length: 10 }, () => randomUUID());
  const cutover = new Date();
  const rollback = new Error("Roll back wl-18 access fixtures");
  const fingerprint = async () => workloadFixtureFingerprint(await Promise.all([
    db.task.count(), db.taskPlanProposal.count(), db.workloadAudit.count(), db.workloadTeamManager.count(),
    db.workloadProgramCoordinator.count(), db.taskParticipation.count(), db.revisionBootstrapRun.count(),
  ]));
  try {
    const before = await fingerprint();
    await assert.rejects(db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      await tx.user.createMany({ data: [author, participant, outsider, manager, inactive].map((id) => ({
        id, email: id + "@test.invalid", name: "wl-18 fixture", passwordHash: "unused",
        role: id === author || id === inactive ? "ADMIN" : "USER", isActive: id !== inactive,
      })) });
      const spoofed = { id: participant, role: "ADMIN", managedTeamIds: [teamId] };
      assert.equal((await loadWorkloadActorFrom(tx, spoofed))?.role, "USER");
      assert.equal(await loadWorkloadActorFrom(tx, { id: inactive }), null);
      assert.equal(await loadWorkloadActorFrom(tx, { id: randomUUID() }), null);
      assert.equal((await requireWorkloadPlanningActor(tx, { id: author })).ok, false);

      await tx.salesTeam.create({ data: { id: teamId, name: "wl-18 " + teamId } });
      await tx.project.createMany({ data: [projectId, noBindingId].map((id) => ({
        id, name: "wl-18 project", ownerId: author,
      })) });
      await tx.projectMember.createMany({ data: [participant, manager].map((userId) => ({ projectId, userId })) });
      await tx.workloadProgram.create({ data: { id: programId, canonicalKey: "wl-18:" + projectId, teamId } });
      await tx.sourceBinding.create({ data: {
        programId, sourceId: projectId, kind: "PROJECT", phase: "DELIVERY", layer: "CONFIRMED", effectiveFrom: new Date("2026-01-01"),
      } });
      const task = await tx.task.create({
        data: { id: taskId, projectId, creatorId: author, assigneeId: author, title: "wl-18 task" },
      });
      const unresolvedTask = await tx.task.create({
        data: { projectId: noBindingId, creatorId: author, assigneeId: author, title: "wl-18 unresolved" },
      });
      await tx.taskParticipation.createMany({ data: [participant, outsider].map((userId) => ({
        taskId, userId, role: "SUPPORT", intensity: "MEDIUM",
      })) });
      await tx.workloadTeamManager.create({ data: { teamId, userId: manager } });
      await bootstrapTaskPlanRevisionsTx(tx, { cutoverAt: cutover, sourceCommit: randomUUID() });
      process.env.WORKLOAD_ENABLED = "false";
      assert.equal(await loadWorkloadActorFrom(tx, { id: author }), null);
      assert.equal((await requireWorkloadPlanningActor(tx, { id: author })).ok, false);
      process.env.WORKLOAD_ENABLED = "true";
      process.env.WORKLOAD_PLANNING_ENABLED = "false";
      assert.equal((await requireWorkloadPlanningActor(tx, { id: author })).ok, false);
      process.env.WORKLOAD_PLANNING_ENABLED = "true";

      const submit = { action: "SUBMIT_TASK_PLAN", taskId } as const;
      assert.ok((await authorizeWorkloadTaskPlan(tx, spoofed, submit)).ok);
      assert.ok((await authorizeWorkloadTaskPlan(tx, { id: author }, submit)).ok);
      assert.equal((await authorizeWorkloadTaskPlan(tx, { id: outsider }, submit)).ok, false);
      assert.equal((await authorizeWorkloadTaskPlan(tx, { id: author }, { ...submit, taskId: unresolvedTask.id })).ok, false);
      const actor = await loadWorkloadActorFrom(tx, { id: manager });
      assert.equal(workloadCan(true, actor, "CONFIGURE"), false);

      const proposal = await tx.taskPlanProposal.create({ data: {
        taskId, authorId: author, basePlanningVersion: task.planningVersion, baseTaskUpdatedAt: task.updatedAt,
        baseRelevantSnapshot: {}, patch: {}, effectiveOn: new Date("2026-12-18"),
      } });
      const approval = { action: "APPROVE_TASK_PLAN", proposalId: proposal.id } as const;
      assert.equal((await authorizeWorkloadTaskPlan(tx, { id: author }, approval)).ok, false);
      assert.equal((await authorizeWorkloadTaskPlan(tx, spoofed, approval)).ok, false);
      assert.ok((await authorizeWorkloadTaskPlan(tx, { id: manager }, approval)).ok);
      await tx.projectMember.delete({ where: { projectId_userId: { projectId, userId: manager } } });
      assert.equal((await authorizeWorkloadTaskPlan(tx, { id: manager }, approval)).ok, false);
      await tx.projectMember.create({ data: { projectId, userId: manager } });
      await tx.workloadTeamManager.delete({ where: { teamId_userId: { teamId, userId: manager } } });
      assert.equal((await authorizeWorkloadTaskPlan(tx, { id: manager }, approval)).ok, false);
      const cancel = { action: "CANCEL_OWN_TASK_PLAN", proposalId: proposal.id } as const;
      assert.ok((await authorizeWorkloadTaskPlan(tx, { id: author }, cancel)).ok);
      assert.equal((await authorizeWorkloadTaskPlan(tx, { id: manager }, cancel)).ok, false);
      assert.equal((await tx.taskPlanProposal.findUniqueOrThrow({ where: { id: proposal.id } })).status, "PENDING");
      assert.equal((await tx.task.findUniqueOrThrow({ where: { id: taskId } })).planningVersion, task.planningVersion);
      throw rollback;
    }, { timeout: 30_000 }), (error) => error === rollback);
    assert.equal(await fingerprint(), before);
  } finally {
    await db.$disconnect();
  }
});
