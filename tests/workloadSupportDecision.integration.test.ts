import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { planSupportDecision } from "../lib/workload/supportDecisions";
import { withWorkloadSupportFixture } from "./helpers/workloadSupportFixture";

test("a support decision atomically retains coordination, allocates support, and queues only the chosen task", async () => {
  await withWorkloadSupportFixture(async (f) => {
    const { db, programId, effectiveOn, endsOn, primary, scope, ids } = f;
    const [task] = f.tasks;
    const segment = { startsOn: effectiveOn, endsOn, adjustmentFactor: 1, adjustmentReason: null } as const;
    const input: Parameters<typeof planSupportDecision>[2] = {
      programId, expectedProgramVersion: scope.programVersion, requestKey: randomUUID(), effectiveOn, reason: "Đổi người thực hiện",
      retained: { participationId: primary.id, expectedVersion: primary.version,
        segments: [{ ...segment, sizingRole: "LEAD", intensity: "MEDIUM" }] },
      support: { participationId: null, expectedVersion: 0, requiredLevel: "AE", phase: "DELIVERY",
        assignee: { kind: "PERSON", userId: f.helper },
        segments: [{ ...segment, sizingRole: "SUPPORT", intensity: "HEAVY" }] },
      scopes: [{ scopeId: scope.id, expectedVersion: scope.version, title: "Lắp đặt", responsibilities: [
        { allocation: "RETAINED", kind: "COORDINATE", startsOn: effectiveOn, endsOn },
        { allocation: "SUPPORT", kind: "EXECUTE", startsOn: effectiveOn, endsOn },
      ] }],
      handovers: [{ id: task.id, planningVersion: task.planningVersion, updatedAt: task.updatedAt.toISOString() }],
    };
    const bad = await planSupportDecision(db, { id: f.admin }, { ...input, requestKey: randomUUID(),
      scopes: [{ ...input.scopes[0], expectedVersion: scope.version - 1 }] });
    assert.ok(!bad.ok && bad.code === "STALE");
    assert.equal(await db.workloadParticipation.count({ where: { programId } }), 1);
    assert.equal((await db.workloadParticipation.findUniqueOrThrow({ where: { id: primary.id } })).version, primary.version);
    assert.equal(await db.supportDecision.count({ where: { programId } }), 0);
    assert.equal((await db.workloadProgram.findUniqueOrThrow({ where: { id: programId } })).version, scope.programVersion);

    const saved = await planSupportDecision(db, { id: f.admin }, input);
    assert.ok(saved.ok);
    assert.deepEqual(await planSupportDecision(db, { id: f.admin }, input), saved);
    assert.equal(saved.value.retainedId, primary.id);
    assert.equal(saved.value.handovers.length, 1);
    assert.equal(saved.value.handovers[0].status, "PLANNED");
    const decision = await db.supportDecision.findUniqueOrThrow({ where: { id: saved.value.id } });
    assert.deepEqual(decision.beforeRevisionIds, primary.segmentIds);
    const after = await db.participationSegment.findMany({ where: { id: { in: decision.afterRevisionIds } } });
    assert.deepEqual(after.map((row) => row.intensity).sort(), ["HEAVY", "MEDIUM"]);
    const responsibilities = await db.scopeResponsibility.findMany({ where: { scopeId: scope.id }, orderBy: { kind: "asc" } });
    assert.equal(responsibilities.find((row) => row.kind === "COORDINATE")?.participationId, primary.id);
    assert.equal(responsibilities.find((row) => row.kind === "EXECUTE")?.participationId, saved.value.supportId);
    assert.equal(await db.handoverIntent.count({ where: { taskId: { in: ids }, status: "PLANNED" } }), 1);
    assert.equal(await db.task.count({ where: { id: { in: ids }, assigneeId: f.lead } }), 2);
  });
});
