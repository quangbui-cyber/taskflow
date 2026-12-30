import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { authorizeWorkloadTaskPlan } from "../lib/workload/access";
import { bootstrapTaskPlanRevisionsTx } from "../lib/workload/revisionBootstrap";
import { resolveEffortTemplate, type EffortTemplateCandidate } from "../lib/workload/templates";
import { assertWorkloadDatabaseIdentity, createWorkloadTestDb, workloadFixtureFingerprint } from "./helpers/workloadTestDb";

test("effort selection rejects ambiguous or missing data instead of choosing an arbitrary version", () => {
  const key = { programTypeCode: "EVENT", tier: "A", workTypeCode: "OPERATIONS", role: "SUPPORT", intensity: "MEDIUM" } as const;
  const row: EffortTemplateCandidate = { ...key, id: "first", startsOn: "2026-11-01", endsOn: null, hoursPerWorkingDay: 0 };
  const another = { ...row, id: "second", hoursPerWorkingDay: 4 };
  assert.equal(resolveEffortTemplate([row, another], key, "2026-11-20").status, "AMBIGUOUS_TEMPLATE");
  assert.equal(resolveEffortTemplate([row], { ...key, intensity: "HEAVY" }, "2026-11-20").status, "MISSING_TEMPLATE");
  assert.equal(resolveEffortTemplate([{ ...row, hoursPerWorkingDay: null }], key, "2026-11-20").status, "MISSING_RATE");
  assert.deepEqual(resolveEffortTemplate([row], key, "2026-11-20"), { status: "MATCHED", templateId: row.id, hoursPerWorkingDay: 0 });
});

test("draft selection verifies original author and grants per source, and stored effort keeps zero explicit", async (t) => {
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
  const [admin, manager, projectA, projectB, programA, programB, workTypeCode] = Array.from({ length: 7 }, () => randomUUID());
  const rollback = new Error("Roll back wl-18 cross-module fixtures");
  const fingerprint = async () => workloadFixtureFingerprint(await Promise.all([
    db.effortTemplateVersion.count(), db.workloadPolicyVersion.count(), db.workloadProgramCoordinator.count(),
    db.draftChange.count(), db.draftApproval.count(), db.taskPlanRevision.count(), db.workloadAudit.count(),
  ]));
  try {
    const before = await fingerprint();
    await assert.rejects(db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      await tx.user.createMany({ data: [admin, manager].map((id) => ({
        id, email: id + "@test.invalid", name: "wl-18 review", role: id === admin ? "ADMIN" : "USER", passwordHash: "unused",
      })) });
      for (const [projectId, programId] of [[projectA, programA], [projectB, programB]]) {
        await tx.project.create({ data: { id: projectId, ownerId: admin, name: "wl-18 source" } });
        await tx.projectMember.create({ data: { projectId, userId: manager } });
        await tx.workloadProgram.create({ data: { id: programId, canonicalKey: "wl-18:" + projectId } });
        await tx.sourceBinding.create({ data: {
          programId, sourceId: projectId, kind: "PROJECT", phase: "DELIVERY", layer: "CONFIRMED", effectiveFrom: new Date("2026-01-01"),
        } });
      }
      await tx.workloadProgramCoordinator.create({ data: { programId: programA, userId: manager } });
      const taskA = await tx.task.create({ data: { projectId: projectA, title: "Source A", creatorId: admin, assigneeId: admin } });
      const taskB = await tx.task.create({ data: { projectId: projectB, title: "Source B", creatorId: admin, assigneeId: admin } });
      await bootstrapTaskPlanRevisionsTx(tx, { cutoverAt: new Date(), sourceCommit: randomUUID() });
      const effectiveOn = new Date("2026-12-20");
      const newProposal = (task: typeof taskA) => tx.taskPlanProposal.create({
        data: { taskId: task.id, authorId: admin, basePlanningVersion: task.planningVersion,
          baseTaskUpdatedAt: task.updatedAt, baseRelevantSnapshot: {}, patch: {}, effectiveOn },
      });
      const [proposalA, proposalB] = await Promise.all([newProposal(taskA), newProposal(taskB)]);
      const draft = await tx.planningDraft.create({ data: { ownerId: manager } });
      const newChange = (task: typeof taskA, proposalId: string, originAuthorId: string) => tx.draftChange.create({
        data: {
          taskId: task.id, draftId: draft.id, originProposalId: proposalId, originAuthorId, kind: "PLAN",
          basePlanningVersion: task.planningVersion, baseTaskUpdatedAt: task.updatedAt,
          baseRelevantSnapshot: {}, patch: {}, effectiveOn,
        },
      });
      const changeA = await newChange(taskA, proposalA.id, admin);
      const changeB = await newChange(taskB, proposalB.id, admin);
      const adulterated = await newChange(taskA, proposalA.id, manager);
      const apply = (actorId: string, changeId: string) =>
        authorizeWorkloadTaskPlan(tx, { id: actorId }, { action: "APPLY_DRAFT_CHANGE", changeId });
      assert.equal((await apply(admin, changeA.id)).ok, false);
      assert.ok((await apply(manager, changeA.id)).ok);
      assert.equal((await apply(manager, changeB.id)).ok, false);
      assert.equal((await apply(admin, adulterated.id)).ok, false);
      await tx.workloadProgramCoordinator.create({ data: { programId: programB, userId: manager } });
      assert.ok((await apply(manager, changeB.id)).ok);
      await tx.user.update({ where: { id: manager }, data: { deletedAt: new Date() } });
      assert.equal((await apply(manager, changeA.id)).ok, false);
      assert.equal(await tx.draftApproval.count({ where: { changeId: { in: [changeA.id, changeB.id] } } }), 0);

      const key = { programTypeCode: "EVENT", tier: "A", workTypeCode, role: "SUPPORT", intensity: "MEDIUM" } as const;
      const global = { ...key, programTypeCode: "GLOBAL", tier: "ANY", startsOn: new Date("2026-12-01") };
      const zero = await tx.effortTemplateVersion.create({ data: { ...global, hoursPerWorkingDay: 0 } });
      await tx.effortTemplateVersion.create({ data: { ...key, startsOn: effectiveOn, hoursPerWorkingDay: null } });
      const rows = await tx.effortTemplateVersion.findMany({ where: { workTypeCode } });
      const candidates = rows.map((row) => ({
        ...row, startsOn: row.startsOn.toISOString().slice(0, 10), endsOn: row.endsOn?.toISOString().slice(0, 10) ?? null,
        hoursPerWorkingDay: row.hoursPerWorkingDay?.toNumber() ?? null,
      }));
      assert.deepEqual(resolveEffortTemplate(candidates, key, "2026-12-19"), {
        status: "MATCHED", templateId: zero.id, hoursPerWorkingDay: 0,
      });
      assert.equal(resolveEffortTemplate(candidates, key, "2026-12-20").status, "MISSING_RATE");
      assert.equal(resolveEffortTemplate(candidates, key, "2026-11-30").status, "MISSING_TEMPLATE");
      assert.equal(resolveEffortTemplate(candidates, key, "2026-12-20", { templateId: zero.id, reason: null }).status, "MISSING_TEMPLATE");
      assert.deepEqual(resolveEffortTemplate(candidates, key, "2026-12-20", { templateId: zero.id, reason: "Approved exception" }), {
        status: "MATCHED", templateId: zero.id, hoursPerWorkingDay: 0,
      });
      throw rollback;
    }, { timeout: 30_000 }), (error) => error === rollback);
    assert.equal(await fingerprint(), before);
  } finally {
    await db.$disconnect();
  }
});
