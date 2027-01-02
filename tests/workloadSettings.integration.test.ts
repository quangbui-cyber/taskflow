import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { bootstrapTaskPlanRevisionsTx } from "../lib/workload/revisionBootstrap";
import {
  getPublishedWorkloadPolicy, publishPolicy, reopenWorkloadPeriod, savePolicyDraft,
  setCapacityOverride, setGrant, setPeriodLock, setStaffLevel,
} from "../lib/workload/settings";
import type { WorkloadPolicyPayload } from "../lib/workload/types";
import { assertWorkloadDatabaseIdentity, createWorkloadTestDb } from "./helpers/workloadTestDb";

test("Admin policy changes use CAS, dated versions, period reopening, and auditable receipts", async () => {
  process.env.WORKLOAD_ENABLED = "true";
  process.env.WORKLOAD_PLANNING_ENABLED = "true";
  const db = await createWorkloadTestDb();
  const rollback = new Error("Roll back wl-19 settings fixtures");
  const [admin, staff, programId] = Array.from({ length: 3 }, () => randomUUID());
  const level = "AE" as const;
  const payload: WorkloadPolicyPayload = {
    monthlyPoints: [], actualCapacity: [{ level, month: "2090-02", points: 0 }],
    calendarVersionIds: [], hoursToPoints: null, staffing: { allowedLevels: [level] },
    onboardingTemplates: [{ templateId: "fixture", level, monthOffset: 0, expectedCapacity: null }],
  };
  try {
    await assert.rejects(db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      await tx.user.createMany({ data: [admin, staff].map((id) => ({
        id, email: id + "@test.invalid", name: "wl-19 settings", role: id === admin ? "ADMIN" : "USER", passwordHash: "unused",
      })) });
      const adminSession = { id: admin };
      const initial = await tx.workloadPolicyDraft.findUnique({ where: { id: "workload-policy" } });
      const request = { requestKey: randomUUID(), expectedVersion: initial?.version ?? 0, effectiveFrom: "2090-02-01", payload };
      const before = await tx.workloadPolicyVersion.count();
      await bootstrapTaskPlanRevisionsTx(tx, { cutoverAt: new Date(), sourceCommit: randomUUID() });

      const spoof = { id: staff, role: "ADMIN" };
      const denied = await savePolicyDraft(tx, spoof, request);
      assert.ok(!denied.ok && denied.code === "FORBIDDEN");
      const draft = await savePolicyDraft(tx, adminSession, request);
      assert.ok(draft.ok);
      assert.deepEqual(await savePolicyDraft(tx, adminSession, request), draft);
      const conflict = await savePolicyDraft(tx, adminSession, { ...request, requestKey: randomUUID() });
      assert.ok(!conflict.ok && conflict.code === "STALE");
      assert.equal(await tx.workloadPolicyVersion.count(), before);

      const month = "2090-02";
      const lock = await setPeriodLock(tx, adminSession, { requestKey: randomUUID(), month, reason: "Period closed" });
      assert.ok(lock.ok);
      const publish = { requestKey: randomUUID(), expectedVersion: draft.value.version };
      const locked = await publishPolicy(tx, adminSession, publish);
      assert.ok(!locked.ok && locked.code === "PERIOD_LOCKED");
      assert.equal(await tx.workloadPolicyVersion.count(), before);
      const lockRow = await tx.workloadPeriodLock.findUniqueOrThrow({ where: { month: new Date(month + "-01") } });
      const reopen = { requestKey: randomUUID(), month, expectedOpenedAuditId: lockRow.openedAuditId, reason: "Correct capacity" };
      const invalid = await reopenWorkloadPeriod(tx, adminSession, { ...reopen, reason: " " });
      assert.ok(!invalid.ok && invalid.code === "INVALID");
      const stale = await reopenWorkloadPeriod(tx, adminSession, { ...reopen, expectedOpenedAuditId: randomUUID() });
      assert.ok(!stale.ok && stale.code === "STALE");
      assert.ok((await reopenWorkloadPeriod(tx, adminSession, reopen)).ok);

      const published = await publishPolicy(tx, adminSession, publish);
      assert.ok(published.ok);
      assert.deepEqual(await publishPolicy(tx, adminSession, publish), published);
      assert.notEqual((await getPublishedWorkloadPolicy(tx, "2090-01-31"))?.id, published.value.id);
      assert.deepEqual((await getPublishedWorkloadPolicy(tx, "2090-02-01"))?.payload, payload);
      assert.equal(await tx.workloadPolicyVersion.count(), before + 1);
      assert.equal(await tx.workloadAudit.count({ where: { idempotencyKey: { in: [request.requestKey, publish.requestKey, reopen.requestKey] } } }), 3);

      const initialLevel = await setStaffLevel(tx, adminSession, {
        requestKey: randomUUID(), userId: staff, expected: null, effectiveOn: "2090-02-01", level,
      });
      assert.ok(initialLevel.ok);
      const nextLevel = await setStaffLevel(tx, adminSession, {
        requestKey: randomUUID(), userId: staff, expected: initialLevel.value, effectiveOn: "2090-03-01", level: "AS",
      });
      assert.ok(nextLevel.ok);
      const history = await tx.workloadStaffLevelHistory.findMany({ where: { userId: staff }, orderBy: { startsOn: "asc" } });
      assert.deepEqual(history.map((row) => [row.level, row.endsOn?.toISOString().slice(0, 10) ?? null]), [["AE", "2090-02-28"], ["AS", null]]);

      const zero = await setCapacityOverride(tx, adminSession, {
        requestKey: randomUUID(), userId: staff, expected: null, effectiveOn: "2090-02-01", reason: "Fixture leave", points: 0,
      });
      assert.ok(zero.ok);
      const unknown = await setCapacityOverride(tx, adminSession, {
        requestKey: randomUUID(), userId: staff, expected: zero.value, effectiveOn: "2090-02-15", reason: "Awaiting capacity", points: null,
      });
      assert.ok(unknown.ok);
      const overrides = await tx.workloadCapacityOverride.findMany({ where: { userId: staff }, orderBy: { startsOn: "asc" } });
      assert.deepEqual(overrides.map((row) => row.points?.toNumber() ?? null), [0, null]);

      await tx.workloadProgram.create({ data: { id: programId, canonicalKey: programId } });
      const grant = { kind: "PROGRAM_COORDINATOR" as const, scopeId: programId, userId: staff, requestKey: randomUUID(),
        granted: true, expectedGranted: false };
      assert.ok((await setGrant(tx, adminSession, grant)).ok);
      const staleGrant = await setGrant(tx, adminSession, { ...grant, requestKey: randomUUID() });
      assert.ok(!staleGrant.ok && staleGrant.code === "STALE");
      assert.ok((await setGrant(tx, adminSession, { ...grant, requestKey: randomUUID(), granted: false, expectedGranted: true })).ok);
      assert.equal(await tx.workloadProgramCoordinator.count({ where: { programId, userId: staff } }), 0);
      throw rollback;
    }, { timeout: 30_000 }), (error) => error === rollback);
  } finally {
    await db.$disconnect();
  }
});
