import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Prisma } from "@prisma/client";
import { assertTaskAccess } from "../lib/taskAccess";
import { assertWorkloadDatabaseIdentity, createWorkloadTestDb, workloadFixtureFingerprint } from "./helpers/workloadTestDb";

const migration = "20261118113000_workload_30";
const tables = ["SupportDecision", "SupportReview", "SupportSignal", "AssignmentRequest", "HandoverIntent"];
const date = (day: string) => new Date(day + "T00:00:00Z");

test("wl-15 installed dated support records, immutable author triggers and history references", async () => {
  const db = await createWorkloadTestDb();
  try {
    assert.deepEqual(await db.$queryRaw<{ migration_name: string }[]>`
      SELECT migration_name FROM "_prisma_migrations"
      WHERE migration_name = ${migration} AND finished_at IS NOT NULL AND rolled_back_at IS NULL
    `, [{ migration_name: migration }]);
    const columns = await db.$queryRaw<{ table_name: string; column_name: string; data_type: string }[]>`
      SELECT table_name, column_name, data_type FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name IN (${Prisma.join(tables)})
    `;
    assert.deepEqual([...new Set(columns.map(({ table_name }) => table_name))].sort(), [...tables].sort());
    assert.deepEqual(columns.filter(({ data_type }) => data_type === "date").map(({ column_name }) => column_name),
      ["effectiveOn", "effectiveOn", "effectiveOn"]);

    const constraints = await db.$queryRaw<{ kind: string; validated: boolean; delete_rule: string }[]>`
      SELECT c.contype::text AS kind, c.convalidated AS validated, c.confdeltype::text AS delete_rule
      FROM pg_constraint c JOIN pg_class rel ON rel.oid = c.conrelid JOIN pg_namespace ns ON ns.oid = rel.relnamespace
      WHERE ns.nspname = 'public' AND rel.relname IN (${Prisma.join(tables)}) AND c.contype IN ('c', 'f')
    `;
    assert.ok(constraints.every(({ validated }) => validated));
    assert.equal(constraints.filter(({ kind }) => kind === "c").length, 5);
    assert.ok(constraints.filter(({ kind, delete_rule }) => kind === "f" && delete_rule === "r").length >= 12);
    assert.equal(constraints.filter(({ kind, delete_rule }) => kind === "f" && delete_rule === "n").length, 1);

    const triggers = await db.$queryRaw<{ name: string }[]>`
      SELECT t.tgname AS name FROM pg_trigger t JOIN pg_class rel ON rel.oid = t.tgrelid
      JOIN pg_namespace ns ON ns.oid = rel.relnamespace
      WHERE ns.nspname = 'public' AND rel.relname IN (${Prisma.join(tables)}) AND NOT t.tgisinternal AND t.tgenabled = 'O'
      AND t.tgname IN ('AssignmentRequest_author_immutable', 'HandoverIntent_origin_immutable', 'SupportReview_append_only')
      ORDER BY t.tgname
    `;
    assert.deepEqual(triggers.map(({ name }) => name), [
      "AssignmentRequest_author_immutable", "HandoverIntent_origin_immutable", "SupportReview_append_only",
    ]);
  } finally {
    await db.$disconnect();
  }
});

async function rejectWrite(tx: Prisma.TransactionClient, write: () => Promise<unknown>, reason: RegExp) {
  await tx.$executeRawUnsafe("SAVEPOINT workload_unit15");
  try {
    await assert.rejects(write, reason);
  } finally {
    await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT workload_unit15");
    await tx.$executeRawUnsafe("RELEASE SAVEPOINT workload_unit15");
  }
}

test("review and scheduled handover storage preserves author, versions and native task state", async () => {
  const db = await createWorkloadTestDb();
  const [ownerId, recipientId, approverId, projectId, taskId, programId] = Array.from({ length: 6 }, () => randomUUID());
  const effectiveOn = date("2026-12-01");
  const rollback = new Error("Roll back all wl-15 fixtures");
  const fingerprint = async () => workloadFixtureFingerprint(await Promise.all([
    db.task.findMany({ select: { id: true, assigneeId: true, updatedAt: true }, orderBy: { id: "asc" } }),
    db.supportDecision.count(), db.supportReview.count(), db.supportSignal.count(),
    db.assignmentRequest.count(), db.handoverIntent.count(), db.workloadAudit.count(),
  ]));
  try {
    const original = await fingerprint();
    await assert.rejects(db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      await tx.user.createMany({ data: [ownerId, recipientId, approverId].map((id) => ({
        id, email: id + "@test.invalid", name: "wl-15 fixture", passwordHash: "unused",
      })) });
      await tx.project.create({ data: { id: projectId, ownerId, name: "wl-15 project" } });
      const task = await tx.task.create({
        data: { id: taskId, projectId, creatorId: ownerId, assigneeId: ownerId, title: "wl-15 native task" },
      });
      await tx.workloadProgram.create({ data: { id: programId, canonicalKey: "program:" + projectId } });
      const person = await tx.workloadParticipation.create({
        data: { programId, phase: "DELIVERY", userId: ownerId, assigneeKey: "PERSON:" + ownerId, requiredLevel: "AE" },
      });

      const revisionId = randomUUID();
      const decision = await tx.supportDecision.create({
        data: { programId, beforeRevisionIds: [], afterRevisionIds: [revisionId], effectiveOn },
      });
      assert.equal(decision.followUp, "OPEN");
      const review = { decisionId: decision.id, kind: "UNCHANGED", actorId: approverId, evidenceRef: revisionId, idempotencyKey: randomUUID() } as const;
      const reviewRow = await tx.supportReview.create({ data: review });
      assert.equal(reviewRow.note, null);
      await rejectWrite(tx, () => tx.supportReview.create({ data: review }), /Unique constraint failed/);
      await rejectWrite(tx, () => tx.supportReview.create({ data: { ...review, kind: "NOTE", idempotencyKey: randomUUID() } }),
        /SupportReview_evidence_and_note_check/);
      await rejectWrite(tx, () => tx.supportReview.update({ where: { id: reviewRow.id }, data: { note: "Rewritten" } }),
        /Workload support reviews are append-only/);
      await rejectWrite(tx, () => tx.supportReview.delete({ where: { id: reviewRow.id } }), /Workload support reviews are append-only/);
      await tx.supportSignal.create({ data: { programId, authorId: recipientId, reason: "Need extra support" } });
      assert.equal(await tx.participationSegment.count({ where: { participationId: person.id } }), 0);

      const request = { authorId: ownerId, participationId: person.id, effectiveOn, baseVersion: person.version, payload: { kind: "SUPPORT" } };
      const pending = await tx.assignmentRequest.create({ data: request });
      assert.equal(pending.status, "PENDING");
      await rejectWrite(tx, () => tx.assignmentRequest.create({ data: { ...request, participationId: randomUUID() } }),
        /Foreign key constraint violated/);
      await rejectWrite(tx, () => tx.assignmentRequest.update({ where: { id: pending.id }, data: { authorId: approverId } }),
        /Workload assignment request author is immutable/);
      const cas = () => tx.assignmentRequest.updateMany({
        where: { id: pending.id, version: pending.version, status: "PENDING" },
        data: { status: "CANCELLED", version: { increment: 1 } },
      });
      assert.equal((await cas()).count, 1);
      assert.equal((await cas()).count, 0);

      const handover = {
        taskId, fromUserId: ownerId, toUserId: recipientId, expectedOwner: { kind: "PROJECT", id: projectId },
        expectedAssigneeId: ownerId, expectedUpdatedAt: task.updatedAt, effectiveOn, approvedBy: approverId,
        originAuthorId: ownerId, idempotencyKey: randomUUID(),
      };
      await rejectWrite(tx, () => tx.handoverIntent.create({ data: { ...handover, approvedBy: ownerId } }),
        /HandoverIntent_actor_and_predecessor_check/);
      const first = await tx.handoverIntent.create({ data: handover });
      assert.equal(first.status, "PLANNED");
      assert.equal(first.originProposalId, null);
      await rejectWrite(tx, () => tx.handoverIntent.create({ data: handover }), /Unique constraint failed/);
      await rejectWrite(tx, () => tx.handoverIntent.update({ where: { id: first.id }, data: { originProposalId: randomUUID() } }),
        /Workload handover origin is immutable/);
      await rejectWrite(tx, () => tx.handoverIntent.create({
        data: { ...handover, predecessorId: randomUUID(), idempotencyKey: randomUUID() },
      }), /Foreign key constraint violated/);

      await tx.handoverIntent.create({ data: {
        ...handover, fromUserId: recipientId, toUserId: approverId, predecessorId: first.id,
        effectiveOn: date("2026-12-02"), idempotencyKey: randomUUID(),
      } });
      const audit = { actorId: approverId, kind: "HANDOVER_PLANNED", entityType: "HANDOVER", entityId: first.id, idempotencyKey: randomUUID() };
      await tx.workloadAudit.create({ data: audit });
      await rejectWrite(tx, async () => {
        await tx.handoverIntent.update({ where: { id: first.id }, data: { status: "CANCELLED" } });
        await tx.workloadAudit.create({ data: audit });
      }, /Unique constraint failed/);
      await rejectWrite(tx, async () => {
        await tx.handoverIntent.update({ where: { id: first.id }, data: { status: "APPLIED" } });
        const access = await assertTaskAccess(tx, { id: recipientId, role: "USER" }, taskId, "EDIT");
        if ("error" in access) throw new Error(access.error);
      }, /Bạn không có quyền/);
      assert.equal((await tx.handoverIntent.findUniqueOrThrow({ where: { id: first.id } })).status, "PLANNED");
      const unmodified = await tx.task.findUniqueOrThrow({ where: { id: taskId } });
      assert.equal(unmodified.assigneeId, ownerId);
      assert.equal(unmodified.updatedAt.toISOString(), task.updatedAt.toISOString());
      throw rollback;
    }, { timeout: 25_000 }), (error) => error === rollback);
    assert.equal(await fingerprint(), original);
  } finally {
    await db.$disconnect();
  }
});
