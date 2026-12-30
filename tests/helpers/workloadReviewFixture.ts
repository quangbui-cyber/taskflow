import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { bootstrapTaskPlanRevisionsTx } from "../../lib/workload/revisionBootstrap";
import { assertWorkloadDatabaseIdentity, createWorkloadTestDb } from "./workloadTestDb";

export async function withReviewTransaction(run: (tx: Prisma.TransactionClient, ids: {
  admin: string; lead: string; outsider: string; project: string; program: string; participation: string; task: string;
}) => Promise<void>) {
  const flags = ["WORKLOAD_ENABLED", "WORKLOAD_PLANNING_ENABLED"] as const;
  const previous = flags.map((flag) => process.env[flag]);
  flags.forEach((flag) => { process.env[flag] = "true"; });
  const db = await createWorkloadTestDb();
  const ids = { admin: randomUUID(), lead: randomUUID(), outsider: randomUUID(), project: randomUUID(),
    program: randomUUID(), participation: randomUUID(), task: randomUUID() };
  const rollback = new Error("Rollback review fixture");
  try {
    await assert.rejects(db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      await tx.user.createMany({ data: [ids.admin, ids.lead, ids.outsider].map((id) => ({
        id, name: "Workload review fixture", email: id + "@test.invalid", passwordHash: "unused", role: id === ids.admin ? "ADMIN" : "USER",
      })) });
      await tx.project.create({ data: { id: ids.project, ownerId: ids.admin, name: "Workload review fixture" } });
      await tx.projectMember.create({ data: { projectId: ids.project, userId: ids.lead } });
      await tx.workloadProgram.create({ data: { id: ids.program, canonicalKey: "program:" + ids.project } });
      await tx.sourceBinding.create({ data: {
        kind: "PROJECT", sourceId: ids.project, programId: ids.program, phase: "DELIVERY", layer: "CONFIRMED", effectiveFrom: new Date("2026-01-01"),
      } });
      await tx.workloadParticipation.create({ data: {
        id: ids.participation, programId: ids.program, phase: "DELIVERY",
        userId: ids.lead, assigneeKey: "PERSON:" + ids.lead, requiredLevel: "AE",
      } });
      await tx.task.create({ data: {
        id: ids.task, projectId: ids.project, creatorId: ids.admin, assigneeId: ids.admin, title: "Linked task", status: "DONE",
      } });
      await bootstrapTaskPlanRevisionsTx(tx, { cutoverAt: new Date(), sourceCommit: randomUUID() });
      await run(tx, ids);
      throw rollback;
    }, { timeout: 30_000 }), (error) => error === rollback);
  } finally {
    await db.$disconnect();
    flags.forEach((flag, i) => {
      if (previous[i] === undefined) delete process.env[flag];
      else process.env[flag] = previous[i];
    });
  }
}
