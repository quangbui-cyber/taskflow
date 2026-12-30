import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createApprovalWaitReminders, recordTaskApprovalReminderTx, TASK_APPROVAL_WAITING } from "../lib/workload/approvalReminders";
import { publishPolicy, savePolicyDraft } from "../lib/workload/settings";
import { addDays, todayVN } from "../lib/workload/timelineDates";
import { withReviewTransaction } from "./helpers/workloadReviewFixture";
import { withWorkloadSupportFixture } from "./helpers/workloadSupportFixture";
import { assertWorkloadDatabaseIdentity } from "./helpers/workloadTestDb";

const clock = (day: string) => new Date(day + "T08:00:00+07:00");

test("approval reminders use the published VN calendar threshold, source visibility, and a stable cycle key", () =>
  withReviewTransaction(async (tx, ids) => {
    const previousCrm = process.env.CRM_ENABLED;
    process.env.CRM_ENABLED = "false";
    try {
      const on = todayVN();
      const reviewStartedAt = clock(addDays(on, -3));
      const task = await tx.task.update({ where: { id: ids.task }, data: {
        status: "WAITING_APPROVAL", reviewStartedAt, reviewCycleId: randomUUID(), assigneeId: ids.lead,
        completedAt: null, reviewApproverName: "Private name", dueDate: clock(addDays(on, 10)),
      } });
      const crm = await tx.client.create({ data: { name: "Reminder fixture " + randomUUID() } });
      const crmTask = await tx.task.create({ data: { title: "CRM", clientId: crm.id, creatorId: ids.admin,
        assigneeId: ids.admin, status: "WAITING_APPROVAL", reviewStartedAt, reviewCycleId: randomUUID() } });
      assert.deepEqual(await createApprovalWaitReminders(tx, clock(on)), []);
      const existingDraft = await tx.workloadPolicyDraft.findUnique({ where: { id: "workload-policy" } });
      const saved = await savePolicyDraft(tx, { id: ids.admin }, { requestKey: randomUUID(),
        expectedVersion: existingDraft?.version ?? 0, effectiveFrom: addDays(on, -4), payload: {
          monthlyPoints: [], actualCapacity: [], calendarVersionIds: [], hoursToPoints: null, approvalWaitDays: 2,
          staffing: { allowedLevels: [] }, onboardingTemplates: [],
        } });
      assert.ok(saved.ok);
      assert.ok((await publishPolicy(tx, { id: ids.admin }, { expectedVersion: saved.value.version, requestKey: randomUUID() })).ok);
      assert.deepEqual(await createApprovalWaitReminders(tx, clock(addDays(on, -1))), []);
      const first = await createApprovalWaitReminders(tx, clock(on));
      assert.deepEqual(first.map((row) => row.userId).sort(), [ids.admin, ids.lead].sort());
      for (const row of first) {
        assert.equal(row.taskId, task.id);
        assert.equal(row.projectId, ids.project);
        assert.equal(row.type, TASK_APPROVAL_WAITING);
        assert.doesNotMatch(row.message, /Private name/);
      }
      assert.deepEqual(await createApprovalWaitReminders(tx, clock(on)), []);
      assert.equal(await tx.notification.count({ where: { taskId: crmTask.id, type: TASK_APPROVAL_WAITING } }), 0);
      const nextCycle = await tx.task.update({ where: { id: task.id }, data: { reviewCycleId: randomUUID(), assigneeId: ids.outsider } });
      assert.deepEqual(await recordTaskApprovalReminderTx(tx, task, clock(on), 2), []);
      const fresh = await createApprovalWaitReminders(tx, clock(on));
      assert.deepEqual(fresh.map((row) => row.userId), [ids.admin]);
      assert.notEqual(fresh[0].dedupeKey, first.find((row) => row.userId === ids.admin)?.dedupeKey);
      const otherProject = await tx.project.create({ data: { name: "Moved reminder", ownerId: ids.admin } });
      await tx.task.update({ where: { id: task.id }, data: { projectId: otherProject.id } });
      assert.deepEqual(await recordTaskApprovalReminderTx(tx, nextCycle, clock(on), 2), []);
      await tx.task.update({ where: { id: task.id }, data: { status: "CHANGES_REQUESTED" } });
      assert.deepEqual(await createApprovalWaitReminders(tx, clock(on)), []);
      const untouched = await tx.task.findUniqueOrThrow({ where: { id: task.id } });
      assert.deepEqual(untouched.dueDate, task.dueDate);
    } finally {
      if (previousCrm === undefined) delete process.env.CRM_ENABLED; else process.env.CRM_ENABLED = previousCrm;
    }
  }));

test("competing reminder writes use the same notification key for each recipient", async () => {
  await withWorkloadSupportFixture(async (f) => {
    const [task] = f.tasks;
    const on = todayVN();
    const prepared = await f.db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      return tx.task.update({ where: { id: task.id }, data: {
        status: "WAITING_APPROVAL", reviewCycleId: randomUUID(), reviewStartedAt: clock(addDays(on, -3)),
      } });
    });
    const work = () => f.db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      return recordTaskApprovalReminderTx(tx, prepared, clock(on), 2);
    });
    const [first, second] = await Promise.all([work(), work()]);
    assert.equal(first.length + second.length, 2);
    assert.equal(await f.db.notification.count({ where: { taskId: task.id, type: TASK_APPROVAL_WAITING } }), 2);
  });
});
