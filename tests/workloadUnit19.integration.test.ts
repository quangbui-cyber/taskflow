import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { authorizeWorkloadTaskPlan } from "../lib/workload/access";
import { bootstrapTaskPlanRevisionsTx } from "../lib/workload/revisionBootstrap";
import { setGrant } from "../lib/workload/settings";
import { resolveTaskEffortTemplate } from "../lib/workload/templates";
import type { WorkloadPolicyPayload } from "../lib/workload/types";
import { assertWorkloadDatabaseIdentity, createWorkloadTestDb } from "./helpers/workloadTestDb";

test("phase B resolves primary effort without a duplicate participant and checks batch rights again after revocation", async () => {
  process.env.WORKLOAD_ENABLED = "true";
  process.env.WORKLOAD_PLANNING_ENABLED = "true";
  const db = await createWorkloadTestDb();
  const rollback = new Error("Roll back wl-19 boundary fixtures");
  const [admin, staff, reviewer, projectId, programId, workTypeCode] = Array.from({ length: 6 }, () => randomUUID());
  const roles = { LEAD: "MEDIUM", SUPPORT: "LIGHT" } as const;
  const policy: WorkloadPolicyPayload = {
    monthlyPoints: [], actualCapacity: [], calendarVersionIds: [], hoursToPoints: null,
    staffing: { allowedLevels: [] }, onboardingTemplates: [],
    programDefaults: [{ programTypeCode: "EVENT", tier: "A", workTypeCode, intensityByRole: roles }],
  };
  try {
    await assert.rejects(db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      await tx.user.createMany({ data: [admin, staff, reviewer].map((id) => ({
        id, email: id + "@test.invalid", name: "wl-19 boundary", role: id === admin ? "ADMIN" : "USER", passwordHash: "unused",
      })) });
      await tx.project.create({ data: { id: projectId, ownerId: admin, name: "wl-19 source" } });
      await tx.projectMember.createMany({ data: [staff, reviewer].map((userId) => ({ projectId, userId })) });
      await tx.workloadProgram.create({ data: { id: programId, canonicalKey: programId } });
      await tx.sourceBinding.create({ data: {
        programId, sourceId: projectId, kind: "PROJECT", phase: "DELIVERY", layer: "CONFIRMED", effectiveFrom: new Date("2026-01-01"),
      } });
      const task = await tx.task.create({ data: { projectId, title: "Fixture task", creatorId: admin, assigneeId: admin } });
      const input = { programId, taskId: task.id, programTypeCode: "EVENT", phase: "DELIVERY", tier: "A",
        userId: admin, on: "2026-12-18", policy } as const;
      const matchingTemplate = { programTypeCode: "EVENT", tier: "A", workTypeCode, role: "LEAD", intensity: "MEDIUM",
        startsOn: new Date("2026-12-01"), endsOn: new Date("2026-12-20"), hoursPerWorkingDay: 0 } as const;
      const template = await tx.effortTemplateVersion.create({ data: matchingTemplate });
      assert.deepEqual(await resolveTaskEffortTemplate(tx, input), { status: "MISSING_ROLE" });
      await tx.workloadParticipation.create({ data: {
        programId, phase: "DELIVERY", assigneeKey: "PERSON:" + admin, userId: admin, requiredLevel: "AD",
        segments: { create: { startsOn: new Date("2026-12-01"), endsOn: new Date("2026-12-31"), sizingRole: "LEAD", intensity: "LIGHT" } },
      } });
      assert.deepEqual(await resolveTaskEffortTemplate(tx, { ...input, policy: null }), { status: "MISSING_WORK_TYPE" });
      assert.deepEqual(await resolveTaskEffortTemplate(tx, input), { status: "MATCHED", templateId: template.id, hoursPerWorkingDay: 0 });
      assert.equal(await tx.taskParticipation.count({ where: { taskId: task.id, userId: admin } }), 0);
      const unset = await tx.effortTemplateVersion.create({ data: {
        ...matchingTemplate, startsOn: new Date("2026-12-21"), endsOn: null, hoursPerWorkingDay: null,
      } });
      assert.equal((await resolveTaskEffortTemplate(tx, { ...input, on: "2026-12-21" })).status, "MISSING_RATE");
      await tx.effortTemplateVersion.deleteMany({ where: { id: { in: [template.id, unset.id] } } });
      assert.equal((await resolveTaskEffortTemplate(tx, input)).status, "MISSING_TEMPLATE");

      await tx.taskParticipation.create({ data: {
        taskId: task.id, liveTaskId: task.id, userId: staff, role: "SUPPORT", intensity: "LIGHT",
        intensityIntervals: { create: { startsOn: new Date("2026-12-18"), endsOn: new Date("2026-12-18"),
          intensity: "LIGHT", overrideRate: 0, reason: "No time allocated on this day" } },
      } });
      assert.deepEqual(await resolveTaskEffortTemplate(tx, { ...input, userId: staff }),
        { status: "MATCHED", templateId: null, hoursPerWorkingDay: 0 });
      assert.equal((await resolveTaskEffortTemplate(tx, { ...input, userId: staff, on: "2026-12-19" })).status, "MISSING_TEMPLATE");
      await bootstrapTaskPlanRevisionsTx(tx, { cutoverAt: new Date(), sourceCommit: randomUUID() });
      const submit = (id: string) => authorizeWorkloadTaskPlan(tx, { id }, { action: "SUBMIT_TASK_PLAN", taskId: task.id });
      assert.ok((await submit(staff)).ok);
      assert.equal((await submit(reviewer)).ok, false);

      const sourceFields = { basePlanningVersion: task.planningVersion, baseTaskUpdatedAt: task.updatedAt,
        baseRelevantSnapshot: {}, patch: {}, effectiveOn: new Date("2090-03-01"), taskId: task.id };
      const proposal = await tx.taskPlanProposal.create({ data: { ...sourceFields, authorId: admin } });
      const draft = await tx.planningDraft.create({ data: { ownerId: reviewer } });
      const change = await tx.draftChange.create({ data: {
        ...sourceFields, draftId: draft.id, kind: "PLAN", originProposalId: proposal.id, originAuthorId: admin,
      } });
      const apply = (id: string) => authorizeWorkloadTaskPlan(tx, { id }, { action: "APPLY_DRAFT_CHANGE", changeId: change.id });
      assert.equal((await apply(admin)).ok, false);
      assert.equal((await apply(reviewer)).ok, false);
      const grant = { kind: "PROGRAM_COORDINATOR" as const, scopeId: programId, userId: reviewer, requestKey: randomUUID(),
        granted: true, expectedGranted: false };
      assert.ok((await setGrant(tx, { id: admin }, grant)).ok);
      assert.ok((await apply(reviewer)).ok);
      await tx.user.update({ where: { id: admin }, data: { role: "USER" } });
      const revoke = { ...grant, requestKey: randomUUID(), granted: false, expectedGranted: true };
      assert.equal((await setGrant(tx, { id: admin }, revoke)).ok, false);
      await tx.user.update({ where: { id: admin }, data: { role: "ADMIN" } });
      assert.ok((await setGrant(tx, { id: admin }, revoke)).ok);
      assert.equal((await apply(reviewer)).ok, false);
      assert.equal(await tx.draftApproval.count({ where: { changeId: change.id } }), 0);
      assert.equal((await tx.taskPlanProposal.findUniqueOrThrow({ where: { id: proposal.id } })).status, "PENDING");
      assert.equal((await tx.task.findUniqueOrThrow({ where: { id: task.id } })).planningVersion, task.planningVersion);
      throw rollback;
    }, { timeout: 30_000 }), (error) => error === rollback);
  } finally {
    await db.$disconnect();
  }
});
