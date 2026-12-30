import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { applyTaskTemplate } from "../lib/workload/taskStepsService";
import { getTaskTemplate, saveTaskTemplate } from "../lib/workload/taskStepTemplates";
import { getProjectRoles, projectRoleSettingsTab, saveProjectRole, saveRole } from "../lib/workload/workRoles";
import { withReviewTransaction } from "./helpers/workloadReviewFixture";

test("role settings tab follows the flag and apply overrides do not change project role defaults", () =>
  withReviewTransaction(async (tx, ids) => {
    const actor = { id: ids.admin };
    assert.deepEqual(projectRoleSettingsTab(), { key: "roles", label: "Vai trò dự án" });
    process.env.WORKLOAD_ENABLED = "false";
    assert.equal(projectRoleSettingsTab(), null);
    process.env.WORKLOAD_ENABLED = "true";

    await tx.projectMember.create({ data: { projectId: ids.project, userId: ids.admin } });
    const first = await saveRole(tx, actor, { name: "Kế toán " + randomUUID(), sortOrder: 1 });
    const second = await saveRole(tx, actor, { name: "Sản xuất " + randomUUID(), sortOrder: 2 });
    assert.ok(first.ok && second.ok);
    const projectId = ids.project;
    assert.ok((await saveProjectRole(tx, actor, { projectId, roleId: first.data.id, userId: ids.lead })).ok);
    const template = await saveTaskTemplate(tx, actor, { name: "Delivery", shared: false, steps: [
      { title: "One", dueOffset: null, roleId: first.data.id },
      { title: "Two", dueOffset: 0, roleId: first.data.id },
    ] });
    assert.ok(template.ok);
    const detail = await getTaskTemplate(tx, actor, template.data.id);
    assert.ok(detail.ok);
    const listed = await getProjectRoles(tx, actor, projectId);
    assert.ok(listed.ok);
    assert.deepEqual(listed.data.slice(0, 2), [
      { roleId: first.data.id, userId: ids.lead }, { roleId: second.data.id, userId: null },
    ]);

    const before = await tx.projectWorkRole.findMany({ where: { projectId }, orderBy: { roleId: "asc" } });
    const [overrideStep] = detail.data.steps;
    const defaults = new Map(listed.data.map(({ roleId, userId }) => [roleId, userId]));
    const assignees = Object.fromEntries(detail.data.steps.map((step) => [step.key, defaults.get(step.roleId!) ?? null]));
    const application = { templateId: detail.data.id, templateVersion: detail.data.version, stepKeys: Object.keys(assignees) };
    const result = await applyTaskTemplate(tx, actor, {
      ...application, taskId: ids.task, assignees: { ...assignees, [overrideStep.key]: ids.admin },
    });
    assert.ok(result.ok);
    assert.deepEqual(result.data.subtasks.map(({ assigneeId }) => assigneeId), [ids.admin, ids.lead]);

    const next = await tx.task.create({ data: { projectId, creatorId: ids.admin, title: "Second parent" } });
    const refreshed = await getProjectRoles(tx, actor, projectId);
    assert.deepEqual(refreshed, listed);
    const nextResult = await applyTaskTemplate(tx, actor, { ...application, taskId: next.id, assignees });
    assert.ok(nextResult.ok);
    assert.deepEqual(nextResult.data.subtasks.map(({ assigneeId }) => assigneeId), [ids.lead, ids.lead]);
    assert.deepEqual(await tx.projectWorkRole.findMany({ where: { projectId }, orderBy: { roleId: "asc" } }), before);
  }));
