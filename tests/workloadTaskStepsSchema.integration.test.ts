import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { assertWorkloadDatabaseIdentity, createWorkloadTestDb } from "./helpers/workloadTestDb";

test("step constraints preserve project cascade and isolate event templates", async () => {
  const db = await createWorkloadTestDb();
  const [ownerId, projectId, parentId, childId, templateId, eventId] = Array.from({ length: 6 }, () => randomUUID());
  const rollback = new Error("Roll back wl-46 fixtures");
  try {
    await assert.rejects(db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      await tx.user.create({ data: { id: ownerId, email: ownerId + "@test.invalid", name: "wl-46", passwordHash: "unused" } });
      await tx.project.create({ data: { id: projectId, ownerId, name: "wl-46" } });
      const task = { projectId, creatorId: ownerId, assigneeId: ownerId, title: "wl-46" };
      await tx.task.create({ data: { ...task, id: parentId } });
      await tx.$executeRawUnsafe("SAVEPOINT self_parent");
      await assert.rejects(
        tx.task.update({ where: { id: parentId }, data: { parentTaskId: parentId } }),
        /Task_parent_task_not_self_check/,
      );
      await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT self_parent");
      await tx.task.create({ data: { ...task, id: childId, parentTaskId: parentId } });
      await tx.project.delete({ where: { id: projectId } });
      assert.equal(await tx.task.count({ where: { id: { in: [parentId, childId] } } }), 0);

      const event = await tx.timelineTemplate.create({ data: { id: eventId, ownerId, kind: "CONFERENCE", name: "Event" } });
      await tx.taskStepTemplate.create({ data: {
        id: templateId, ownerId, name: "Task", steps: { create: { key: "one", title: "Step" } },
      } });
      await tx.taskStepTemplate.delete({ where: { id: templateId } });
      assert.equal(await tx.taskStepTemplateStep.count({ where: { templateId } }), 0);
      assert.deepEqual(await tx.timelineTemplate.findUnique({ where: { id: eventId } }), event);
      throw rollback;
    }), (error) => error === rollback);
  } finally {
    await db.$disconnect();
  }
});
