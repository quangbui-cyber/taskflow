import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { saveParticipationSegments, type SaveParticipationInput } from "../lib/workload/participations";
import { bootstrapTaskPlanRevisionsTx } from "../lib/workload/revisionBootstrap";
import { setGrant, setPeriodLock } from "../lib/workload/settings";
import { assertWorkloadDatabaseIdentity, createWorkloadTestDb } from "./helpers/workloadTestDb";

test("participation CAS preserves the pre-change history, isolates co-leads, and respects revoked grants and period locks", async () => {
  process.env.WORKLOAD_ENABLED = "true";
  process.env.WORKLOAD_PLANNING_ENABLED = "true";
  const db = await createWorkloadTestDb();
  const rollback = new Error("Roll back wl-20 participation fixtures");
  const [admin, lead, coLead, programId] = Array.from({ length: 4 }, () => randomUUID());
  const segment = { startsOn: "2090-03-01", endsOn: "2090-05-31", sizingRole: "LEAD",
    intensity: "MEDIUM", adjustmentFactor: 1, adjustmentReason: null } as const;
  try {
    await assert.rejects(db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      await tx.user.createMany({ data: [admin, lead, coLead].map((id) => ({
        id, email: id + "@test.invalid", name: "wl-20 allocation", role: id === admin ? "ADMIN" : "USER", passwordHash: "unused",
      })) });
      await tx.workloadProgram.create({ data: { id: programId, canonicalKey: programId } });
      await bootstrapTaskPlanRevisionsTx(tx, { cutoverAt: new Date(), sourceCommit: randomUUID() });
      const adminSession = { id: admin };
      const grant = { requestKey: randomUUID(), kind: "PROGRAM_COORDINATOR" as const, scopeId: programId, userId: lead,
        granted: true, expectedGranted: false };
      assert.ok((await setGrant(tx, adminSession, grant)).ok);
      const create: SaveParticipationInput = { programId, expectedProgramVersion: 1, requestKey: randomUUID(),
        participationId: null, expectedVersion: 0, phase: "DELIVERY", assignee: { kind: "PERSON", userId: lead },
        requiredLevel: "AM", effectiveOn: segment.startsOn, segments: [segment] };
      const first = await saveParticipationSegments(tx, { id: lead }, create);
      assert.ok(first.ok);
      assert.deepEqual(await saveParticipationSegments(tx, { id: lead }, create), first);
      const second = await saveParticipationSegments(tx, adminSession, { ...create, requestKey: randomUUID(),
        expectedProgramVersion: first.value.programVersion, assignee: { kind: "PERSON", userId: coLead } });
      assert.ok(second.ok);
      assert.notEqual(second.value.id, first.value.id);
      const duplicate = await saveParticipationSegments(tx, adminSession, { ...create, requestKey: randomUUID(),
        expectedProgramVersion: second.value.programVersion });
      assert.ok(!duplicate.ok && duplicate.code === "STALE");
      const patch = { programId, expectedProgramVersion: second.value.programVersion, requestKey: randomUUID(),
        participationId: first.value.id, expectedVersion: first.value.version, effectiveOn: "2090-04-01",
        segments: [{ ...segment, startsOn: "2090-04-01", intensity: "HEAVY" as const }] };
      const updated = await saveParticipationSegments(tx, { id: lead }, patch);
      assert.ok(updated.ok);
      const stale = await saveParticipationSegments(tx, { id: lead }, { ...patch, requestKey: randomUUID(),
        expectedProgramVersion: updated.value.programVersion });
      assert.ok(!stale.ok && stale.code === "STALE");
      const segments = await tx.participationSegment.findMany({ where: { participationId: first.value.id }, orderBy: { startsOn: "asc" } });
      assert.deepEqual(segments.map((row) => [row.startsOn.toISOString().slice(0, 10), row.endsOn.toISOString().slice(0, 10), row.intensity]), [
        ["2090-03-01", "2090-03-31", "MEDIUM"], ["2090-04-01", "2090-05-31", "HEAVY"],
      ]);
      assert.equal(await tx.participationSegment.count({ where: { participationId: second.value.id, intensity: "MEDIUM" } }), 1);

      assert.ok((await setGrant(tx, adminSession, { ...grant, requestKey: randomUUID(), granted: false, expectedGranted: true })).ok);
      assert.equal((await saveParticipationSegments(tx, { id: lead }, patch)).ok, false);
      assert.ok((await setPeriodLock(tx, adminSession, { month: "2090-04", requestKey: randomUUID(), reason: "Reviewed" })).ok);
      const locked = await saveParticipationSegments(tx, adminSession, { ...patch, requestKey: randomUUID(),
        expectedProgramVersion: updated.value.programVersion, expectedVersion: updated.value.version, segments: [] });
      assert.ok(!locked.ok && locked.code === "PERIOD_LOCKED");
      assert.equal((await tx.workloadProgram.findUniqueOrThrow({ where: { id: programId } })).version, updated.value.programVersion);
      throw rollback;
    }, { timeout: 30_000 }), (error) => error === rollback);
  } finally {
    await db.$disconnect();
  }
});

test("overlapping requests with the same program version produce one update and one stale result", async () => {
  process.env.WORKLOAD_ENABLED = "true";
  process.env.WORKLOAD_PLANNING_ENABLED = "true";
  const db = await createWorkloadTestDb();
  const [admin, programId, firstKey, secondKey] = Array.from({ length: 4 }, () => randomUUID());
  const session = { id: admin };
  let bootstrapId: string | undefined;
  try {
    bootstrapId = await db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      await tx.user.create({ data: {
        id: admin, email: admin + "@test.invalid", name: "wl-20 concurrency", role: "ADMIN", passwordHash: "unused",
      } });
      await tx.workloadProgram.create({ data: { id: programId, canonicalKey: programId } });
      const existing = await tx.revisionBootstrapRun.findFirst({ where: { status: "COMPLETE" } });
      if (existing) return;
      const bootstrap = await bootstrapTaskPlanRevisionsTx(tx, { cutoverAt: new Date(), sourceCommit: programId });
      return bootstrap.id;
    });
    const start: SaveParticipationInput = { programId, expectedProgramVersion: 1, participationId: null,
      expectedVersion: 0, requestKey: firstKey, phase: "DELIVERY", assignee: { kind: "PERSON", userId: admin },
      requiredLevel: "AD", effectiveOn: "2090-03-01", segments: [{
        startsOn: "2090-03-01", endsOn: "2090-03-20", sizingRole: "LEAD", intensity: "LIGHT",
        adjustmentFactor: 1, adjustmentReason: null,
      }] };
    const result = await Promise.all([
      saveParticipationSegments(db, session, start),
      saveParticipationSegments(db, session, { ...start, requestKey: secondKey }),
    ]);
    assert.deepEqual(result.map((item) => item.ok ? "OK" : item.code).sort(), ["OK", "STALE"]);
    assert.equal(await db.workloadParticipation.count({ where: { programId } }), 1);
    assert.equal(await db.workloadAudit.count({ where: { idempotencyKey: { in: [firstKey, secondKey] } } }), 1);
  } finally {
    try {
      await db.$transaction(async (tx) => {
        await assertWorkloadDatabaseIdentity(tx);
        if (bootstrapId) {
          await tx.taskPlanRevision.deleteMany({ where: { bootstrapRunId: bootstrapId } });
          await tx.revisionBootstrapRun.deleteMany({ where: { id: bootstrapId, sourceCommit: programId } });
        }
        await tx.workloadAudit.deleteMany({ where: { entityId: programId, actorId: admin, idempotencyKey: { in: [firstKey, secondKey] } } });
        await tx.participationSegment.deleteMany({ where: { participation: { programId } } });
        await tx.workloadParticipation.deleteMany({ where: { programId } });
        await tx.workloadProgram.deleteMany({ where: { id: programId, canonicalKey: programId } });
        await tx.user.deleteMany({ where: { id: admin, email: admin + "@test.invalid" } });
      });
    } finally {
      await db.$disconnect();
    }
  }
});
