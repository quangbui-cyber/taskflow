import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { getProjectTimeline } from "../lib/workload/timelineService";
import { readCompanyTaskAssignments } from "../lib/workload/sources";
import { mutateTaskWithReview } from "../lib/workload/taskReview";
import { addDays, todayVN } from "../lib/workload/timelineDates";
import { withWorkloadSupportFixture } from "./helpers/workloadSupportFixture";
import { assertWorkloadDatabaseIdentity } from "./helpers/workloadTestDb";

test("timeline keeps the source task ID and party type, while company summaries exclude private labels", async () => {
  await withWorkloadSupportFixture(async (f) => {
    const [task] = f.tasks;
    const today = todayVN();
    const end = addDays(today, 4);
    const privateName = "Private name " + randomUUID();
    const saved = await f.db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      return tx.task.update({ where: { id: task.id }, data: {
        executionParty: "SUPPLIER", externalPartyName: privateName, plannedStartOn: new Date(today), plannedEndOn: new Date(end),
        dueDate: new Date(today + "T07:00:00Z"), status: "CHANGES_REQUESTED",
        reviewCycleId: randomUUID(), reviewStartedAt: new Date(),
      } });
    });
    const input = { projectId: f.projectId, from: today, to: end };
    const timeline = await getProjectTimeline(f.db, { id: f.lead }, input);
    assert.ok(timeline.ok);
    const plan = timeline.data.plans.find((row) => row.taskId === task.id);
    assert.equal(plan?.executionParty, "SUPPLIER");
    assert.equal(plan.dueDate, saved.dueDate?.toISOString());
    assert.equal(plan.canEditPlan, false);
    assert.doesNotMatch(JSON.stringify(timeline), new RegExp(privateName));
    const claimedAdmin = { id: f.reviewer, role: "ADMIN" };
    assert.equal((await getProjectTimeline(f.db, claimedAdmin, input)).ok, false);
    const company = await readCompanyTaskAssignments(f.db, today, end);
    assert.ok(company?.some((row) => row.id === task.id && row.status === "CHANGES_REQUESTED"));
    assert.doesNotMatch(JSON.stringify(company), new RegExp(privateName));

    const forged = await mutateTaskWithReview(f.db, { id: f.reviewer }, {
      taskId: task.id, expectedUpdatedAt: saved.updatedAt.toISOString(), executionParty: "CLIENT",
      externalPartyName: "Forged", data: {},
    });
    assert.equal(forged.ok, false);
    const prior = process.env.WORKLOAD_PLANNING_ENABLED;
    process.env.WORKLOAD_PLANNING_ENABLED = "false";
    try {
      const stillReadable = await getProjectTimeline(f.db, { id: f.lead }, input);
      assert.ok(stillReadable.ok);
      assert.equal(stillReadable.data.plans.find((row) => row.taskId === task.id)?.executionParty, "SUPPLIER");
      const native = await mutateTaskWithReview(f.db, { id: f.lead }, {
        taskId: task.id, expectedUpdatedAt: saved.updatedAt.toISOString(), data: { description: "Native edit fixture" },
      });
      assert.ok(native.ok);
      assert.equal(native.current.status, "CHANGES_REQUESTED");
      assert.equal(native.current.executionParty, "SUPPLIER");
      assert.deepEqual(native.current.dueDate, saved.dueDate);
    } finally {
      if (prior === undefined) delete process.env.WORKLOAD_PLANNING_ENABLED; else process.env.WORKLOAD_PLANNING_ENABLED = prior;
    }
  });
});
