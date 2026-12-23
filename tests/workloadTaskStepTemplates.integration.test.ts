import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { deleteTaskTemplate, getTaskTemplate, listTaskTemplates, saveTaskTemplate } from "../lib/workload/taskStepTemplates";
import { assertWorkloadDatabaseIdentity, createWorkloadTestDb } from "./helpers/workloadTestDb";

test("task templates honor privacy, owner and admin mutations, and CAS", async () => {
  const db = await createWorkloadTestDb();
  const users = Array.from({ length: 3 }, () => randomUUID());
  const [owner, outsider, admin] = users.map((id) => ({ id }));
  const oldEnabled = process.env.WORKLOAD_ENABLED;
  process.env.WORKLOAD_ENABLED = "true";
  const input = {
    name: "Mẫu việc", shared: false, steps: [{ title: "Việc con", roleId: null, roleLabel: "Kế toán", dueOffset: -1 }],
  };
  try {
    await db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      await tx.user.createMany({ data: users.map((id) => ({
        id, email: id + "@test.invalid", name: "wl-47", passwordHash: "unused",
        ...(id === admin.id ? { role: "ADMIN" } : {}),
      })) });
    });
    const created = await saveTaskTemplate(db, owner, input);
    assert.ok(created.ok);
    const { id, version } = created.data;
    const list = await listTaskTemplates(db, outsider);
    assert.ok(list.ok);
    assert.ok(!list.data.some((row) => row.id === id));
    assert.equal((await getTaskTemplate(db, outsider, id)).ok, false);
    assert.equal((await saveTaskTemplate(db, outsider, { ...input, id, expectedVersion: version })).ok, false);
    assert.equal((await deleteTaskTemplate(db, outsider, { id, expectedVersion: version })).ok, false);
    const shared = await saveTaskTemplate(db, admin, { ...input, id, expectedVersion: version, shared: true });
    assert.ok(shared.ok);
    const read = await getTaskTemplate(db, outsider, id);
    assert.ok(read.ok);
    assert.equal(read.data.canEdit, false);
    assert.equal(read.data.steps[0].roleLabel, "Kế toán");
    const stale = await saveTaskTemplate(db, owner, { ...input, id, expectedVersion: version });
    assert.ok(!stale.ok && stale.code === "STALE");
    assert.ok((await deleteTaskTemplate(db, admin, { id, expectedVersion: shared.data.version })).ok);
    assert.equal(await db.workloadAudit.count({ where: { entityId: id } }), 3);
  } finally {
    try {
      await db.$transaction(async (tx) => {
        await assertWorkloadDatabaseIdentity(tx);
        await tx.workloadAudit.deleteMany({ where: { actorId: { in: users }, entityType: "TASK_STEP_TEMPLATE" } });
        await tx.taskStepTemplate.deleteMany({ where: { ownerId: { in: users } } });
        await tx.user.deleteMany({ where: { id: { in: users } } });
      });
    } finally {
      if (oldEnabled === undefined) delete process.env.WORKLOAD_ENABLED;
      else process.env.WORKLOAD_ENABLED = oldEnabled;
      await db.$disconnect();
    }
  }
});
