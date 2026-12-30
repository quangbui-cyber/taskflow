import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import test from "node:test";
import { assertWorkloadDatabaseIdentity, createWorkloadTestDb } from "./helpers/workloadTestDb";

async function rejectsWrite(tx: Prisma.TransactionClient, run: () => Promise<unknown>, code: string | RegExp) {
  await tx.$executeRawUnsafe("SAVEPOINT w64_schema_write");
  try {
    await assert.rejects(run, code instanceof RegExp ? (error: Error) => code.test(error.message) : (error) => (error as { code?: string }).code === code);
  } finally {
    await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT w64_schema_write");
    await tx.$executeRawUnsafe("RELEASE SAVEPOINT w64_schema_write");
  }
}

test("W-64 stores unique roles and restricts role deletion while assignments cascade", async () => {
  const db = await createWorkloadTestDb();
  const [ownerId, memberId, projectId, secondProjectId, roleId, templateId] = Array.from({ length: 6 }, () => randomUUID());
  const rollback = new Error("Rollback W-64 schema fixtures");
  try {
    await assert.rejects(db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      const migrations = await tx.$queryRaw<{ migration_name: string }[]>`
        SELECT migration_name FROM "_prisma_migrations"
        WHERE migration_name = '20261223100000_workload_w64_roles_parent_dates'
          AND finished_at IS NOT NULL AND rolled_back_at IS NULL
      `;
      assert.equal(migrations.length, 1);
      await tx.user.createMany({ data: [ownerId, memberId].map((id) => ({
        id, email: id + "@test.invalid", name: "wl-51 fixture", passwordHash: "unused",
      })) });
      await tx.project.createMany({ data: [projectId, secondProjectId].map((id) => ({ id, ownerId, name: "wl-51 fixture" })) });
      const legacy = await tx.task.create({ data: { projectId, title: "Legacy shape", creatorId: ownerId } });
      assert.equal(legacy.parentDatesMode, null);
      const name = "Role " + roleId;
      await tx.workRole.create({ data: { id: roleId, name, nameKey: name.toLowerCase(), sortOrder: 1 } });
      await rejectsWrite(tx, () => tx.workRole.create({ data: {
        name: name.toUpperCase(), nameKey: name.toLowerCase(), sortOrder: 2,
      } }), "P2002");
      await tx.projectWorkRole.create({ data: { projectId, roleId, userId: ownerId } });
      await rejectsWrite(tx, () => tx.projectWorkRole.create({ data: { projectId, roleId, userId: memberId } }), "P2002");
      await rejectsWrite(tx, () => tx.workRole.delete({ where: { id: roleId } }), /ProjectWorkRole_roleId_fkey/);
      await tx.project.delete({ where: { id: projectId } });
      assert.equal(await tx.projectWorkRole.count({ where: { projectId, roleId } }), 0);
      await tx.projectWorkRole.create({ data: { projectId: secondProjectId, roleId, userId: memberId } });
      await tx.user.delete({ where: { id: memberId } });
      assert.equal(await tx.projectWorkRole.count({ where: { projectId: secondProjectId, roleId } }), 0);
      await tx.taskStepTemplate.create({ data: { id: templateId, ownerId, name: "Work template", steps: { create: {
        key: "one", title: "Step", roleId, roleLabel: "Original label",
      } } } });
      await rejectsWrite(tx, () => tx.workRole.delete({ where: { id: roleId } }), /TaskStepTemplateStep_roleId_fkey/);
      await tx.taskStepTemplate.delete({ where: { id: templateId } });
      await tx.workRole.delete({ where: { id: roleId } });
      throw rollback;
    }), (error) => error === rollback);
  } finally {
    await db.$disconnect();
  }
});
