import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { promisify } from "node:util";
import { GET, POST } from "../app/api/cron/workload-handovers/route";
import { planHandovers } from "../lib/workload/handovers";
import { ensureOfficialPlanningSnapshot } from "../lib/workload/officialReadBoundary";
import { resolveAppliedPlanAt, resolveApprovedForecastPlanAt } from "../lib/workload/revisionResolver";
import { applyDuePlanningRevisions } from "../lib/workload/revisionWorker";
import { setGrant } from "../lib/workload/settings";
import { addDays, todayVN } from "../lib/workload/timelineDates";
import { approveActivationFixture } from "./helpers/workloadActivationFixture";
import { withReviewTransaction } from "./helpers/workloadReviewFixture";
import { withWorkloadSupportFixture } from "./helpers/workloadSupportFixture";
import { assertWorkloadTestDatabaseUrl, workloadTestEnvironment } from "./helpers/workloadTestDb";

const clock = (on: string) => new Date(on + "T00:00:00+07:00");

test("cron authorizes GET and POST, enforces flag-off, and accepts only the server clock", async (t) => {
  const secret = randomUUID();
  const flags = { CRON_SECRET: secret, WORKLOAD_ENABLED: "false", WORKLOAD_PLANNING_ENABLED: "true" };
  const original = Object.fromEntries(Object.keys(flags).map((key) => [key, process.env[key]]));
  Object.assign(process.env, flags);
  t.after(() => { for (const [key, value] of Object.entries(original)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  } });
  const url = "http://127.0.0.1/api/cron/workload-handovers";
  const headers = { authorization: "Bearer " + secret };
  assert.equal((await GET(new Request(url))).status, 401);
  assert.equal((await POST(new Request(url, { method: "POST", headers: { authorization: "Bearer invalid" } }))).status, 401);
  assert.deepEqual(await (await GET(new Request(url, { headers }))).json(), { ok: true, skipped: "WORKLOAD_DISABLED" });
  process.env.WORKLOAD_ENABLED = "true";
  assert.equal((await GET(new Request(url + "?now=2099-01-01", { headers }))).status, 400);
  assert.equal((await POST(new Request(url, { method: "POST", headers, body: JSON.stringify({ now: "2099-01-01" }) }))).status, 400);
  process.env.WORKLOAD_PLANNING_ENABLED = "false";
  const result = await POST(new Request(url, { method: "POST", headers, body: "" }));
  assert.equal(result.status, 200);
  assert.deepEqual((await result.json()).revisions, { applied: 0, needsReview: 0, deferred: 0 });
});

test("revision worker and first official read race through activation just once, even when delayed", () =>
  withWorkloadSupportFixture(async (f) => {
    const [task] = f.tasks;
    const on = f.effectiveOn;
    const end = addDays(on, 2);
    const id = await approveActivationFixture(f.db, { taskId: task.id, authorId: f.lead, approverId: f.admin, on, end });
    const original = await resolveAppliedPlanAt(f.db, task.id, on);
    assert.ok(original);
    assert.equal((await resolveApprovedForecastPlanAt(f.db, task.id, on))?.label, "PLANNED_NOT_APPLIED");
    assert.equal((await applyDuePlanningRevisions(f.db, { now: new Date(clock(on).getTime() - 1) })).applied, 0);
    assert.deepEqual(await f.db.task.findUniqueOrThrow({ where: { id: task.id } }), task);
    const asOf = clock(addDays(on, 1));
    await Promise.all([applyDuePlanningRevisions(f.db, { now: asOf }),
      ensureOfficialPlanningSnapshot(f.db, { taskIds: [task.id], asOf })]);
    assert.equal((await resolveAppliedPlanAt(f.db, task.id, addDays(on, -1)))?.id, original.id);
    assert.equal((await resolveAppliedPlanAt(f.db, task.id, on))?.id, id);
    assert.equal(await resolveApprovedForecastPlanAt(f.db, task.id, on), null);
    const native = await f.db.task.findUniqueOrThrow({ where: { id: task.id } });
    assert.equal(native.plannedStartOn?.toISOString().slice(0, 10), on);
    assert.equal(native.plannedEndOn?.toISOString().slice(0, 10), end);
    assert.equal(native.planningVersion, task.planningVersion + 1);
    assert.equal(await f.db.workloadAudit.count({ where: { entityId: id, kind: "REVISION_ACTIVATED" } }), 1);
    assert.equal((await applyDuePlanningRevisions(f.db, { now: asOf })).applied, 0);
  }));

test("a fixed milestone added before activation keeps the previous official revision and the native schedule", () =>
  withReviewTransaction(async (tx, f) => {
    const on = addDays(todayVN(), 7);
    assert.ok((await setGrant(tx, { id: f.admin }, { kind: "PROGRAM_COORDINATOR", scopeId: f.program, userId: f.lead,
      granted: true, expectedGranted: false, requestKey: randomUUID() })).ok);
    const id = await approveActivationFixture(tx, {
      taskId: f.task, authorId: f.admin, approverId: f.lead, on, end: addDays(on, 3),
    });
    const baseline = await resolveAppliedPlanAt(tx, f.task, on);
    const native = await tx.task.findUniqueOrThrow({ where: { id: f.task } });
    const milestone = await tx.projectMilestone.create({ data: {
      projectId: f.project, title: "New fixed milestone", onDate: new Date(on), isFixed: true,
    } });
    await tx.milestoneTaskConstraint.create({ data: {
      milestoneId: milestone.id, taskId: f.task, boundary: "FINISH", relation: "ON_OR_BEFORE",
    } });
    assert.equal((await applyDuePlanningRevisions(tx, { now: clock(on) })).needsReview, 1);
    assert.deepEqual(await tx.task.findUniqueOrThrow({ where: { id: f.task } }), native);
    assert.equal((await resolveAppliedPlanAt(tx, f.task, on))?.id, baseline?.id);
    assert.equal((await resolveAppliedPlanAt(tx, f.task, on))?.validTo, null);
    const audit = await tx.workloadAudit.findFirstOrThrow({ where: { entityId: id, kind: "REVISION_NEEDS_REVIEW" } });
    assert.equal((audit.after as { reason: string }).reason, "MILESTONE_CHANGED");
  }));

test("isolated CLI rejects other database names and applies the planned handover in a separate process", () =>
  withWorkloadSupportFixture(async (f) => {
    const [task] = f.tasks;
    const program = await f.db.workloadProgram.findUniqueOrThrow({ where: { id: f.programId } });
    const queued = await planHandovers(f.db, { id: f.admin }, {
      programId: program.id, expectedProgramVersion: program.version, requestKey: randomUUID(), effectiveOn: f.effectiveOn,
      toUserId: f.helper, tasks: [{ id: task.id, planningVersion: task.planningVersion, updatedAt: task.updatedAt.toISOString() }],
    });
    assert.ok(queued.ok);
    const [intent] = queued.value.outcomes;
    assert.equal(intent.status, "PLANNED");
    const args = ["--import", "tsx", "scripts/workload/worker.mts", "--test-clock", clock(f.effectiveOn).toISOString()];
    const env = { ...workloadTestEnvironment(process.env, assertWorkloadTestDatabaseUrl(process.env.WORKLOAD_TEST_DATABASE_URL)),
      WORKLOAD_ENABLED: "true", WORKLOAD_PLANNING_ENABLED: "true" };
    const execute = promisify(execFile);
    await assert.rejects(execute(process.execPath, args, { env: { ...env,
      WORKLOAD_TEST_DATABASE_URL: "postgresql://127.0.0.1/invalid_workload_target" }, timeout: 15_000, windowsHide: true }),
    (error: unknown) => (error as { stderr: string }).stderr.includes("require a loopback PostgreSQL URL"));
    assert.equal((await f.db.task.findUniqueOrThrow({ where: { id: task.id } })).assigneeId, f.lead);
    const output = await execute(process.execPath, args, { env, timeout: 15_000, windowsHide: true });
    assert.equal(JSON.parse(output.stdout).handovers.applied, 1);
    assert.equal((await f.db.task.findUniqueOrThrow({ where: { id: task.id } })).assigneeId, f.helper);
    assert.equal(await f.db.workloadAudit.count({ where: { entityId: intent.intentId, kind: "HANDOVER_APPLIED" } }), 1);
  }));
