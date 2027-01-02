import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setGrant } from "../lib/workload/settings";
import { getTaskTemplate, saveTaskTemplate } from "../lib/workload/taskStepTemplates";
import { getProjectRoles, listRoles, saveProjectRole, saveRole } from "../lib/workload/workRoles";
import { withReviewTransaction } from "./helpers/workloadReviewFixture";

test("catalog and project assignments enforce their own rights, keep order and resolve legacy labels", () =>
  withReviewTransaction(async (tx, ids) => {
    const admin = { id: ids.admin };
    const lead = { id: ids.lead };
    const outsider = { id: ids.outsider };
    const roleName = "Kế toán " + randomUUID();
    const denied = await saveRole(tx, lead, { name: roleName });
    assert.ok(!denied.ok && denied.code === "FORBIDDEN");
    const role = await saveRole(tx, admin, { name: roleName });
    const second = await saveRole(tx, admin, { name: "Pháp chế " + randomUUID(), sortOrder: 1 });
    assert.ok(role.ok && second.ok);
    const duplicate = await saveRole(tx, admin, { name: " " + roleName.toUpperCase() + " " });
    assert.ok(!duplicate.ok && duplicate.message === "Vai trò này đã có");
    const sorted = await listRoles(tx, lead);
    assert.ok(sorted.ok);
    assert.equal(sorted.data[0].id, second.data.id);
    assert.deepEqual(sorted.data.map(({ sortOrder }) => sortOrder), sorted.data.map((_, i) => i + 1));
    const bumped = await saveRole(tx, admin, { id: role.data.id, name: roleName, sortOrder: 1 });
    assert.ok(bumped.ok && bumped.data.sortOrder === 1);
    const roleId = role.data.id;
    const link = { projectId: ids.project, roleId };
    assert.ok((await setGrant(tx, admin, { kind: "PROGRAM_COORDINATOR", scopeId: ids.program, userId: ids.outsider,
      granted: true, expectedGranted: false, requestKey: randomUUID(),
    })).ok);
    assert.equal((await saveProjectRole(tx, outsider, { ...link, userId: ids.lead })).ok, false);
    const nonmember = await saveProjectRole(tx, admin, { ...link, userId: ids.outsider });
    assert.ok(!nonmember.ok && nonmember.code === "INVALID");
    assert.ok((await saveProjectRole(tx, lead, { ...link, userId: ids.lead })).ok);
    const other = await tx.project.create({ data: { ownerId: ids.admin, name: "Other fixture",
      members: { create: { userId: ids.admin } },
    } });
    assert.ok((await saveProjectRole(tx, admin, { projectId: other.id, roleId, userId: ids.admin })).ok);
    const otherRoles = await getProjectRoles(tx, admin, other.id);
    assert.ok(otherRoles.ok);
    assert.equal(otherRoles.data.find((row) => row.roleId === roleId)?.userId, ids.admin);

    const template = await tx.taskStepTemplate.create({ data: { ownerId: ids.admin, name: "Old template", steps: { create: {
      key: "legacy", title: "Legacy step", roleLabel: " " + roleName.toLowerCase() + " ",
    } } } });
    const converted = await getTaskTemplate(tx, admin, template.id);
    assert.ok(converted.ok);
    assert.equal(converted.data.steps[0].roleId, roleId);
    assert.equal(converted.data.steps[0].roleLabel, roleName);
    const templateInput = { name: "New template", shared: false, steps: [{ title: "Step", dueOffset: null, roleId }] };
    const unknown = await saveTaskTemplate(tx, admin, { ...templateInput, steps: [{ ...templateInput.steps[0], roleId: randomUUID() }] });
    assert.ok(!unknown.ok && unknown.code === "INVALID");
    const stored = await saveTaskTemplate(tx, admin, templateInput);
    assert.ok(stored.ok);

    await tx.projectMember.delete({ where: { projectId_userId: { projectId: ids.project, userId: ids.lead } } });
    const stillStored = await tx.projectWorkRole.findUniqueOrThrow({ where: { projectId_roleId: link } });
    assert.equal(stillStored.userId, ids.lead);
    const noMember = await getProjectRoles(tx, admin, ids.project);
    assert.ok(noMember.ok);
    assert.equal(noMember.data.find((row) => row.roleId === roleId)?.userId, null);
    assert.ok((await saveRole(tx, admin, { id: roleId, name: roleName, active: false })).ok);
    const hidden = await getProjectRoles(tx, admin, ids.project);
    assert.ok(hidden.ok);
    assert.ok(!hidden.data.some((row) => row.roleId === roleId));
    const preserved = await getTaskTemplate(tx, admin, stored.data.id);
    assert.ok(preserved.ok);
    assert.equal(preserved.data.steps[0].roleLabel, roleName);

    const events = await tx.workloadAudit.findMany({ where: {
      OR: [{ entityType: "WORK_ROLE", entityId: { in: [roleId, second.data.id] } },
        { entityType: "PROJECT_WORK_ROLE", entityId: { in: [JSON.stringify([ids.project, roleId]), JSON.stringify([other.id, roleId])] } }],
    } });
    assert.equal(events.length, 6);
    assert.equal(new Set(events.map(({ idempotencyKey }) => idempotencyKey)).size, events.length);
  }));
