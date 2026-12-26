import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Prisma } from "@prisma/client";
import { assertTaskAccess } from "../lib/taskAccess";
import { assertWorkloadDatabaseIdentity, createWorkloadTestDb, workloadFixtureFingerprint } from "./helpers/workloadTestDb";

const migration = "20261118114000_workload_40";
const tables = ["TaskPlanProposal", "PlanningDraft", "DraftChange", "DraftApproval", "TaskPlanRevision", "RevisionBootstrapRun"];
const date = (day: string) => new Date(day + "T00:00:00Z");

test("wl-16 contains the proposal foreign key and excludes overlap only for official revisions", async () => {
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
    assert.equal(columns.filter(({ data_type }) => data_type === "date").length, 10);

    const constraints = await db.$queryRaw<{ name: string; kind: string; validated: boolean; delete_rule: string; definition: string }[]>`
      SELECT c.conname AS name, c.contype::text AS kind, c.convalidated AS validated,
        c.confdeltype::text AS delete_rule, pg_get_constraintdef(c.oid) AS definition
      FROM pg_constraint c JOIN pg_class rel ON rel.oid = c.conrelid JOIN pg_namespace ns ON ns.oid = rel.relnamespace
      WHERE ns.nspname = 'public' AND (rel.relname IN (${Prisma.join(tables)}) OR c.conname = 'HandoverIntent_originProposalId_fkey')
        AND c.contype IN ('c', 'f', 'x')
    `;
    assert.ok(constraints.every(({ validated }) => validated));
    assert.deepEqual(constraints.filter(({ kind }) => kind === "c").map(({ name }) => name).sort(), [
      "DraftChange_live_task_identity_check", "RevisionBootstrapRun_complete_evidence_check",
      "TaskPlanProposal_live_task_identity_check", "TaskPlanRevision_approver_check",
      "TaskPlanRevision_evidence_check", "TaskPlanRevision_external_party_name_check",
      "TaskPlanRevision_live_task_identity_check", "TaskPlanRevision_official_validity_check", "TaskPlanRevision_planned_dates_check",
    ]);
    assert.deepEqual(constraints.filter(({ kind, delete_rule }) => kind === "f" && delete_rule === "n").map(({ name }) => name).sort(),
      ["DraftChange_liveTaskId_fkey", "TaskPlanProposal_liveTaskId_fkey", "TaskPlanRevision_liveTaskId_fkey"]);
    assert.ok(constraints.filter(({ kind, name }) => kind === "f" && !name.endsWith("_liveTaskId_fkey"))
      .every(({ delete_rule }) => delete_rule === "r"));
    assert.ok(constraints.some(({ name }) => name === "HandoverIntent_originProposalId_fkey"));
    const [exclusion] = constraints.filter(({ kind }) => kind === "x");
    assert.equal(exclusion?.name, "TaskPlanRevision_applied_no_overlap");
    assert.match(exclusion.definition, /daterange.+\[\].+WHERE.+APPLIED/);
    const indexes = await db.$queryRaw<{ indexname: string }[]>`
      SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'TaskPlanRevision'
        AND indexname = 'TaskPlanRevision_activationKey_key' AND indexdef LIKE 'CREATE UNIQUE INDEX%'
    `;
    assert.equal(indexes.length, 1);
  } finally {
    await db.$disconnect();
  }
});

async function rejectWrite(tx: Prisma.TransactionClient, write: () => Promise<unknown>, reason: RegExp) {
  await tx.$executeRawUnsafe("SAVEPOINT workload_unit16");
  try {
    await assert.rejects(write, reason);
  } finally {
    await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT workload_unit16");
    await tx.$executeRawUnsafe("RELEASE SAVEPOINT workload_unit16");
  }
}

test("drafts and forecast revisions preserve the official baseline until an atomic activation", async () => {
  const db = await createWorkloadTestDb();
  const [authorId, approverId, projectId, taskId] = Array.from({ length: 4 }, () => randomUUID());
  const currentDate = date("2026-11-01");
  const proposedFrom = date("2026-11-16");
  const dayBefore = date("2026-11-15");
  const rollback = new Error("Roll back all wl-16 fixtures");
  const fingerprint = async () => workloadFixtureFingerprint(await Promise.all([
    db.task.findMany({ select: { id: true, plannedStartOn: true, plannedEndOn: true, planningVersion: true }, orderBy: { id: "asc" } }),
    db.taskPlanProposal.count(), db.planningDraft.count(), db.draftChange.count(), db.draftApproval.count(),
    db.taskPlanRevision.count(), db.revisionBootstrapRun.count(), db.handoverIntent.count(), db.workloadAudit.count(),
  ]));
  try {
    const before = await fingerprint();
    await assert.rejects(db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      await tx.user.createMany({ data: [authorId, approverId].map((id) => ({
        id, email: id + "@test.invalid", name: "wl-16 fixture", passwordHash: "unused",
      })) });
      await tx.project.create({ data: { id: projectId, ownerId: authorId, name: "wl-16 project" } });
      const task = await tx.task.create({ data: {
        id: taskId, projectId, creatorId: authorId, assigneeId: authorId, title: "wl-16 task",
        plannedStartOn: currentDate, plannedEndOn: currentDate,
      } });
      const base = {
        taskId, basePlanningVersion: task.planningVersion,
        baseRelevantSnapshot: { ownerKind: "PROJECT", ownerId: projectId, assigneeId: authorId },
      };
      const proposalBase = {
        ...base, baseTaskUpdatedAt: task.updatedAt, effectiveOn: proposedFrom,
        patch: { plannedStartOn: "2026-11-16", plannedEndOn: "2026-11-16" },
      };
      const proposal = await tx.taskPlanProposal.create({ data: { ...proposalBase, authorId } });
      await rejectWrite(tx, () => tx.taskPlanProposal.update({ where: { id: proposal.id }, data: { authorId: approverId } }),
        /Workload plan proposal author is immutable/);
      const draft = await tx.planningDraft.create({ data: { ownerId: approverId } });
      const change = await tx.draftChange.create({ data: {
        ...proposalBase, draftId: draft.id, kind: "PLAN", originProposalId: proposal.id, originAuthorId: authorId,
      } });
      await rejectWrite(tx, () => tx.draftChange.update({ where: { id: change.id }, data: { originAuthorId: approverId } }),
        /Workload draft origin is immutable/);
      await tx.draftApproval.create({ data: { changeId: change.id, actorId: approverId, grantSnapshot: { native: "EDIT" } } });

      const run = await tx.revisionBootstrapRun.create({ data: { cutoverAt: currentDate, sourceCommit: randomUUID() } });
      await rejectWrite(tx, () => tx.revisionBootstrapRun.update({ where: { id: run.id }, data: { status: "COMPLETE" } }),
        /RevisionBootstrapRun_complete_evidence_check/);
      await tx.revisionBootstrapRun.update({ where: { id: run.id }, data: { status: "COMPLETE", counts: { tasks: 1 }, checksum: "fixture" } });
      const baseline = await tx.taskPlanRevision.create({ data: {
        ...base, proposedFrom: currentDate, validFrom: currentDate, status: "APPLIED",
        plannedStartOn: currentDate, plannedEndOn: currentDate, participantsSnapshot: [],
        provenance: "BOOTSTRAP", bootstrapRunId: run.id, evidenceHash: randomUUID(),
      } });
      const next = {
        ...base, proposedFrom, plannedStartOn: proposedFrom, plannedEndOn: proposedFrom,
        participantsSnapshot: [], status: "APPROVED_FUTURE", provenance: "PROPOSAL",
        sourceProposalId: proposal.id, originAuthorId: authorId, approvedBy: approverId,
      } satisfies Prisma.TaskPlanRevisionUncheckedCreateInput;
      await rejectWrite(tx, () => tx.taskPlanRevision.create({ data: { ...next, validFrom: proposedFrom } }),
        /TaskPlanRevision_official_validity_check/);
      await rejectWrite(tx, () => tx.taskPlanRevision.create({ data: { ...next, approvedBy: authorId } }),
        /TaskPlanRevision_approver_check/);
      await rejectWrite(tx, () => tx.taskPlanRevision.create({
        data: { ...next, plannedEndOn: null },
      }), /TaskPlanRevision_planned_dates_check/);
      const future = await tx.taskPlanRevision.create({ data: next });
      assert.equal(future.validFrom, null);
      await rejectWrite(tx, () => tx.taskPlanRevision.update({ where: { id: future.id }, data: { originAuthorId: approverId } }),
        /Workload revision origin is immutable/);

      const handover = {
        taskId, fromUserId: authorId, toUserId: approverId, expectedOwner: { kind: "PROJECT", id: projectId },
        expectedAssigneeId: authorId, expectedUpdatedAt: task.updatedAt, effectiveOn: proposedFrom, approvedBy: approverId,
        originAuthorId: authorId, idempotencyKey: randomUUID(),
      };
      await rejectWrite(tx, () => tx.handoverIntent.create({ data: { ...handover, originProposalId: randomUUID() } }),
        /Foreign key constraint violated/);
      const scheduled = await tx.handoverIntent.create({ data: { ...handover, originProposalId: proposal.id } });

      const activation = { status: "APPLIED", activatedOn: proposedFrom, validFrom: proposedFrom, activationKey: randomUUID() } as const;
      await rejectWrite(tx, () => tx.taskPlanRevision.update({ where: { id: future.id }, data: activation }),
        /TaskPlanRevision_applied_no_overlap/);
      await rejectWrite(tx, async () => {
        await tx.taskPlanRevision.update({ where: { id: baseline.id }, data: { validTo: dayBefore } });
        await tx.taskPlanRevision.update({ where: { id: future.id }, data: activation });
        const access = await assertTaskAccess(tx, { id: approverId, role: "USER" }, taskId, "EDIT");
        if ("error" in access) throw new Error(access.error);
      }, /Bạn không có quyền/);
      const unchanged = await tx.taskPlanRevision.findUniqueOrThrow({ where: { id: baseline.id } });
      assert.equal(unchanged.validTo, null);
      assert.equal((await tx.taskPlanRevision.findUniqueOrThrow({ where: { id: future.id } })).status, "APPROVED_FUTURE");
      assert.equal((await tx.task.findUniqueOrThrow({ where: { id: taskId } })).plannedStartOn?.toISOString(), currentDate.toISOString());

      const rejected = await tx.taskPlanRevision.create({ data: { ...next, status: "NEEDS_REVIEW" } });
      assert.equal(rejected.validTo, null);
      await tx.taskPlanRevision.update({ where: { id: baseline.id }, data: { validTo: dayBefore } });
      const cas = () => tx.taskPlanRevision.updateMany({
        where: { id: future.id, version: future.version, status: "APPROVED_FUTURE" },
        data: { ...activation, version: { increment: 1 } },
      });
      assert.equal((await cas()).count, 1);
      assert.equal((await cas()).count, 0);
      await rejectWrite(tx, () => tx.taskPlanRevision.update({
        where: { id: rejected.id }, data: { activationKey: activation.activationKey },
      }), /Unique constraint failed/);
      assert.equal(await tx.taskPlanRevision.count({ where: { taskId, status: "APPLIED" } }), 2);

      await tx.task.delete({ where: { id: taskId } });
      assert.equal((await tx.taskPlanProposal.findUniqueOrThrow({ where: { id: proposal.id } })).liveTaskId, null);
      assert.equal((await tx.draftChange.findUniqueOrThrow({ where: { id: change.id } })).liveTaskId, null);
      assert.equal((await tx.handoverIntent.findUniqueOrThrow({ where: { id: scheduled.id } })).liveTaskId, null);
      assert.equal(await tx.taskPlanRevision.count({ where: { taskId, liveTaskId: null, status: "APPLIED" } }), 2);
      throw rollback;
    }, { timeout: 25_000 }), (error) => error === rollback);
    assert.equal(await fingerprint(), before);
  } finally {
    await db.$disconnect();
  }
});
