import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { cancelHandover, planHandovers } from "../lib/workload/handovers";
import { saveParticipationSegments } from "../lib/workload/participations";
import { bootstrapTaskPlanRevisionsTx } from "../lib/workload/revisionBootstrap";
import { linkScopeTasks, saveScope, workloadScopeTaskState } from "../lib/workload/scopes";
import { setGrant } from "../lib/workload/settings";
import { addDays, todayVN } from "../lib/workload/timelineDates";
import { assertWorkloadDatabaseIdentity, createWorkloadTestDb } from "./helpers/workloadTestDb";

test("scope links do not assign tasks or add effort slots, and selecting one task queues and cancels only its handover", async () => {
  process.env.WORKLOAD_ENABLED = "true";
  process.env.WORKLOAD_PLANNING_ENABLED = "true";
  const db = await createWorkloadTestDb();
  const rollback = new Error("Roll back wl-20 boundary fixtures");
  const [admin, lead, helper, outsider, programId, projectId, otherProjectId, otherProgramId] =
    Array.from({ length: 8 }, () => randomUUID());
  const effectiveOn = addDays(todayVN(), 7);
  const endsOn = addDays(effectiveOn, 10);
  try {
    await assert.rejects(db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      await tx.user.createMany({ data: [admin, lead, helper, outsider].map((id) => ({
        id, email: id + "@test.invalid", name: "wl-20 scope", role: id === admin ? "ADMIN" : "USER", passwordHash: "unused",
      })) });
      for (const [id, program] of [[projectId, programId], [otherProjectId, otherProgramId]]) {
        await tx.project.create({ data: { id, name: "Fixture", ownerId: admin } });
        await tx.workloadProgram.create({ data: { id: program, canonicalKey: program } });
        await tx.sourceBinding.create({ data: { programId: program, kind: "PROJECT", sourceId: id,
          phase: "DELIVERY", layer: "CONFIRMED", effectiveFrom: new Date("2026-01-01") } });
      }
      await tx.projectMember.createMany({ data: [lead, helper].map((userId) => ({ projectId, userId })) });
      const tasks = await tx.task.createManyAndReturn({ data: [projectId, projectId, projectId, otherProjectId].map((owner, index) => ({
        title: "Fixture " + index, projectId: owner, creatorId: admin, assigneeId: lead,
      })) });
      const local = tasks.filter((task) => task.projectId === projectId);
      const other = tasks.find((task) => task.projectId === otherProjectId)!;
      await bootstrapTaskPlanRevisionsTx(tx, { cutoverAt: new Date(), sourceCommit: randomUUID() });
      const session = { id: admin };
      const create = { programId, participationId: null, expectedVersion: 0, phase: "DELIVERY", requiredLevel: "AM",
        effectiveOn, segments: [{ startsOn: effectiveOn, endsOn, sizingRole: "LEAD", intensity: "MEDIUM",
          adjustmentFactor: 1, adjustmentReason: null }] } as const;
      const primary = await saveParticipationSegments(tx, session, { ...create, requestKey: randomUUID(), expectedProgramVersion: 1,
        assignee: { kind: "PERSON", userId: lead } });
      assert.ok(primary.ok);
      const coLead = await saveParticipationSegments(tx, session, { ...create, requestKey: randomUUID(),
        expectedProgramVersion: primary.value.programVersion, assignee: { kind: "PERSON", userId: helper } });
      assert.ok(coLead.ok);

      let programVersion = coLead.value.programVersion;
      const scopes = [];
      for (const [index, kind] of (["EXECUTE", "COORDINATE", "REVIEW"] as const).entries()) {
        const saved = await saveScope(tx, session, { programId, expectedProgramVersion: programVersion, requestKey: randomUUID(),
          scopeId: null, expectedVersion: 0, title: "Fixture " + kind, effectiveOn,
          responsibilities: [{ participationId: primary.value.id, kind, startsOn: effectiveOn, endsOn }] });
        assert.ok(saved.ok);
        scopes.push(saved.value.id);
        const empty = await tx.scopeTask.findMany({ where: { scopeId: saved.value.id } });
        assert.equal(workloadScopeTaskState(empty.map(() => ({ status: null }))), "UNLINKED");
        const link = { programId, expectedProgramVersion: saved.value.programVersion, requestKey: randomUUID(),
          scopeId: saved.value.id, expectedVersion: saved.value.version };
        assert.equal((await linkScopeTasks(tx, session, { ...link, taskIds: [other.id] })).ok, false);
        const linked = await linkScopeTasks(tx, session, { ...link, taskIds: [local[index].id] });
        assert.ok(linked.ok);
        programVersion = linked.value.programVersion;
      }
      assert.equal(await tx.workloadParticipation.count({ where: { programId } }), 2);
      assert.equal(await tx.scopeResponsibility.count({ where: { scopeId: { in: scopes } } }), 3);
      assert.equal(await tx.scopeTask.count({ where: { scopeId: { in: scopes } } }), 3);

      const chosen = local[0];
      const plan = { programId, expectedProgramVersion: programVersion, requestKey: randomUUID(), effectiveOn, toUserId: helper,
        tasks: [{ id: chosen.id, planningVersion: chosen.planningVersion, updatedAt: chosen.updatedAt.toISOString() }] };
      assert.equal((await planHandovers(tx, { id: outsider }, plan)).ok, false);
      const grant = { requestKey: randomUUID(), kind: "PROGRAM_COORDINATOR" as const, scopeId: programId, userId: outsider,
        granted: true, expectedGranted: false };
      assert.ok((await setGrant(tx, session, grant)).ok);
      const outsideSource = await planHandovers(tx, { id: outsider }, { ...plan, requestKey: randomUUID() });
      assert.ok(outsideSource.ok);
      assert.deepEqual(outsideSource.value.outcomes, [{ taskId: chosen.id, status: "NOT_SCHEDULABLE", reason: "SOURCE" }]);

      const selected = await planHandovers(tx, session, { ...plan, expectedProgramVersion: outsideSource.value.programVersion });
      assert.ok(selected.ok);
      assert.equal(selected.value.outcomes.length, 1);
      const [intent] = await tx.handoverIntent.findMany({ where: { taskId: { in: local.map((task) => task.id) } } });
      assert.ok(intent);
      assert.equal(intent.status, "PLANNED");
      assert.equal(intent.taskId, chosen.id);
      assert.equal(await tx.handoverIntent.count({ where: { taskId: { in: local.map((task) => task.id) } } }), 1);
      assert.equal(await tx.task.count({ where: { projectId, assigneeId: lead } }), 3);
      const cancel = await cancelHandover(tx, session, { programId, expectedProgramVersion: selected.value.programVersion,
        intentId: intent.id, expectedVersion: intent.version, requestKey: randomUUID(), reason: "Scope retained by lead" });
      assert.ok(cancel.ok);
      assert.equal((await tx.handoverIntent.findUniqueOrThrow({ where: { id: intent.id } })).status, "CANCELLED");
      assert.equal(await tx.task.count({ where: { projectId, assigneeId: lead } }), 3);
      throw rollback;
    }, { timeout: 30_000 }), (error) => error === rollback);
  } finally {
    await db.$disconnect();
  }
});
