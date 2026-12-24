import { createHash } from "node:crypto";
import { Prisma, type RevisionBootstrapRun, type Task } from "@prisma/client";
import { addDays, isISODate, todayVN } from "./timelineDates";
import type {
  PlanningBootstrapCounts, PlanningBootstrapInput, PlanningReadiness, RevisionPlanDates,
} from "./planningTypes";

type Tx = Prisma.TransactionClient;
type ReadinessDb = Pick<Tx, "revisionBootstrapRun">;
type BaselineTask = Pick<Task,
  "id" | "createdAt" | "updatedAt" | "assigneeId" | "projectId" | "clientId" | "opportunityId" |
  "plannedStartOn" | "plannedEndOn" | "workTypeCode" | "planningVersion" | "timelineGroupId"
>;
type PlanAudit = { id: string; sourceTaskId: string | null; before: Prisma.JsonValue; after: Prisma.JsonValue; createdAt: Date };
type AuditedPlan = RevisionPlanDates & { planningVersion: number };
type Evidence = {
  startsOn: string;
  validTo: string | null;
  plan: AuditedPlan;
  auditId: string | null;
};
const batchSize = 200;

const dbDay = (day: string) => new Date(day + "T00:00:00Z");
const dateKey = (date: Date | null) => date?.toISOString().slice(0, 10) ?? null;

function jsonObject(value: Prisma.JsonValue): value is Prisma.JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readAuditedPlan(value: Prisma.JsonValue, taskId: string): AuditedPlan | null {
  if (!jsonObject(value) || value.taskId !== taskId) return null;
  const { plannedStartOn, plannedEndOn, planningVersion } = value;
  if (typeof planningVersion !== "number" || !Number.isSafeInteger(planningVersion) || planningVersion < 0) return null;
  if (plannedStartOn === null && plannedEndOn === null) return { plannedStartOn, plannedEndOn, planningVersion };
  if (!isISODate(plannedStartOn) || !isISODate(plannedEndOn) || plannedStartOn > plannedEndOn) return null;
  return { plannedStartOn, plannedEndOn, planningVersion };
}

function samePlan(a: AuditedPlan, b: AuditedPlan) {
  return a.planningVersion === b.planningVersion &&
    a.plannedStartOn === b.plannedStartOn && a.plannedEndOn === b.plannedEndOn;
}

function currentPlan(task: BaselineTask): AuditedPlan {
  return {
    planningVersion: task.planningVersion,
    plannedStartOn: dateKey(task.plannedStartOn),
    plannedEndOn: dateKey(task.plannedEndOn),
  };
}

function relevantSnapshot(task: BaselineTask) {
  return {
    projectId: task.projectId, clientId: task.clientId, opportunityId: task.opportunityId,
    assigneeId: task.assigneeId, timelineGroupId: task.timelineGroupId,
  };
}

function collectEvidence(task: BaselineTask, audits: readonly PlanAudit[], cutoverDay: string): Evidence[] {
  const createdOn = todayVN(task.createdAt);
  const current = currentPlan(task);
  const history: Evidence[] = [];
  let expected = current;
  // Input is newest first. Stop at the first missing or inconsistent version.
  for (const audit of audits) {
    const after = readAuditedPlan(audit.after, task.id);
    const before = readAuditedPlan(audit.before, task.id);
    const startsOn = todayVN(audit.createdAt);
    if (!after || !before || !samePlan(after, expected) ||
      before.planningVersion + 1 !== after.planningVersion || startsOn < createdOn) break;
    const next = history.at(-1);
    if (next?.startsOn !== startsOn) {
      history.push({ startsOn, validTo: next ? addDays(next.startsOn, -1) : null, plan: after, auditId: audit.id });
    }
    expected = before;
  }
  return history.length ? history.reverse() : [{
    startsOn: createdOn > cutoverDay ? createdOn : cutoverDay, validTo: null, plan: current, auditId: null,
  }];
}

function trustedCounts(value: Prisma.JsonValue): value is PlanningBootstrapCounts {
  if (!jsonObject(value)) return false;
  const { tasks, revisions, unplanned, withoutAuditedStart, withAuditedStart } = value;
  const isCount = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
  return isCount(tasks) && isCount(revisions) && isCount(unplanned) && isCount(withoutAuditedStart) &&
    isCount(withAuditedStart) && unplanned <= tasks && tasks <= revisions &&
    withoutAuditedStart + withAuditedStart === tasks;
}

function completed(run: RevisionBootstrapRun | null): run is RevisionBootstrapRun & { counts: PlanningBootstrapCounts; checksum: string } {
  return run?.status === "COMPLETE" && !!run.checksum && /^[a-f\d]{64}$/.test(run.checksum) && trustedCounts(run.counts);
}

function findLatestBootstrap(db: ReadinessDb) {
  return db.revisionBootstrapRun.findFirst({ orderBy: [{ cutoverAt: "desc" }, { id: "desc" }] });
}

export async function requireWorkloadPlanningReady(db: ReadinessDb): Promise<PlanningReadiness> {
  const run = await findLatestBootstrap(db);
  if (!completed(run)) {
    return { ok: false, code: "BOOTSTRAP_REQUIRED", message: "Cần hoàn tất dữ liệu lịch trước khi bật lập kế hoạch" };
  }
  return { ok: true, runId: run.id, cutoverAt: run.cutoverAt, counts: run.counts, checksum: run.checksum };
}

export async function bootstrapTaskPlanRevisionsTx(tx: Tx, input: PlanningBootstrapInput): Promise<RevisionBootstrapRun> {
  const { cutoverAt, sourceCommit, auditCursor } = input;
  if (!Number.isFinite(cutoverAt.getTime()) || !sourceCommit.trim()) throw new Error("Invalid Workload bootstrap metadata");
  // Conflicts with Task writes and row lockers, but allows ordinary Task reads during cutover.
  await tx.$executeRaw`LOCK TABLE "Task" IN EXCLUSIVE MODE`;
  const previous = await findLatestBootstrap(tx);
  if (completed(previous)) {
    if (previous.cutoverAt.getTime() !== cutoverAt.getTime() || previous.sourceCommit !== sourceCommit ||
      (auditCursor != null && previous.auditCursor !== auditCursor)) throw new Error("Workload bootstrap has already completed");
    return previous;
  }
  if (previous && (previous.cutoverAt.getTime() !== cutoverAt.getTime() || previous.sourceCommit !== sourceCommit)) {
    throw new Error("A Workload bootstrap with different cutover metadata already exists");
  }

  const auditLimit = auditCursor != null
    ? await tx.timelineAudit.findFirst({ where: { id: auditCursor, createdAt: { lte: cutoverAt } }, select: { id: true, createdAt: true } })
    : await tx.timelineAudit.findFirst({
      where: { createdAt: { lte: cutoverAt } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true, createdAt: true },
    });
  if (auditCursor != null && !auditLimit) throw new Error("Unknown Workload bootstrap audit cursor");
  if (previous && previous.auditCursor !== (auditLimit?.id ?? null)) throw new Error("Workload bootstrap audit cursor changed");

  const run = previous ?? await tx.revisionBootstrapRun.create({
    data: { cutoverAt, sourceCommit, auditCursor: auditLimit?.id ?? null },
  });
  const cutoverDay = todayVN(cutoverAt);
  const counts = { tasks: 0, revisions: 0, unplanned: 0, withoutAuditedStart: 0, withAuditedStart: 0 };
  const digest = createHash("sha256").update(JSON.stringify([cutoverAt.toISOString(), sourceCommit, run.auditCursor]));
  let cursor: string | null = null;
  for (;;) {
    const ids: { id: string }[] = await tx.$queryRaw(Prisma.sql`
      SELECT id FROM "Task" ${cursor === null ? Prisma.empty : Prisma.sql`WHERE id > ${cursor}`}
      ORDER BY id LIMIT ${batchSize} FOR UPDATE
    `);
    if (!ids.length) break;
    cursor = ids[ids.length - 1].id;
    const taskIds = ids.map(({ id }) => id);
    const tasks = await tx.task.findMany({
      where: { id: { in: taskIds } },
      select: {
        id: true, createdAt: true, updatedAt: true, assigneeId: true, projectId: true, clientId: true, opportunityId: true,
        plannedStartOn: true, plannedEndOn: true, workTypeCode: true, planningVersion: true, timelineGroupId: true,
      },
      orderBy: { id: "asc" },
    });
    const audits = auditLimit ? await tx.timelineAudit.findMany({
      where: { kind: "PLAN_SAVED", sourceTaskId: { in: taskIds }, OR: [
        { createdAt: { lt: auditLimit.createdAt } }, { createdAt: auditLimit.createdAt, id: { lte: auditLimit.id } },
      ] },
      select: { id: true, sourceTaskId: true, before: true, after: true, createdAt: true },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    }) : [];
    const byTask = new Map<string, PlanAudit[]>();
    for (const audit of audits) {
      if (!audit.sourceTaskId) continue;
      const taskAudits = byTask.get(audit.sourceTaskId) ?? [];
      taskAudits.push(audit);
      byTask.set(audit.sourceTaskId, taskAudits);
    }

    const rows: Prisma.TaskPlanRevisionCreateManyInput[] = [];
    for (const task of tasks) {
      const history = collectEvidence(task, byTask.get(task.id) ?? [], cutoverDay);
      counts.tasks += 1;
      counts.revisions += history.length;
      if (!task.plannedStartOn) counts.unplanned += 1;
      if (history[0].auditId) counts.withAuditedStart += 1;
      else counts.withoutAuditedStart += 1;
      for (const evidence of history) {
        const evidenceHash = createHash("sha256").update(JSON.stringify([task.id, evidence])).digest("hex");
        digest.update(evidenceHash);
        rows.push({
          taskId: task.id, proposedFrom: dbDay(evidence.startsOn), validFrom: dbDay(evidence.startsOn),
          validTo: evidence.validTo ? dbDay(evidence.validTo) : null,
          plannedStartOn: evidence.plan.plannedStartOn ? dbDay(evidence.plan.plannedStartOn) : null,
          plannedEndOn: evidence.plan.plannedEndOn ? dbDay(evidence.plan.plannedEndOn) : null,
          participantsSnapshot: Prisma.JsonNull,
          workTypeCode: evidence.validTo === null ? task.workTypeCode : null,
          basePlanningVersion: evidence.plan.planningVersion,
          baseRelevantSnapshot: {
            ...(evidence.validTo === null ? relevantSnapshot(task) : {}),
            ...(evidence.auditId ? { timelineAuditId: evidence.auditId } : {}),
          },
          provenance: "BOOTSTRAP", bootstrapRunId: run.id, evidenceHash,
          evidenceFrom: evidence.auditId ? dbDay(evidence.startsOn) : null,
          evidenceTo: evidence.auditId && evidence.validTo ? dbDay(evidence.validTo) : null,
          status: "APPLIED",
        });
      }
    }
    if (rows.length) await tx.taskPlanRevision.createMany({ data: rows, skipDuplicates: true });
  }
  const [totalTasks, baselineCount, evidenceCount] = await Promise.all([
    tx.task.count(),
    tx.taskPlanRevision.count({ where: { bootstrapRunId: run.id, status: "APPLIED", validTo: null } }),
    tx.taskPlanRevision.count({ where: { bootstrapRunId: run.id, status: "APPLIED" } }),
  ]);
  if (totalTasks !== counts.tasks || baselineCount !== counts.tasks || evidenceCount !== counts.revisions) {
    throw new Error("Workload bootstrap did not cover all Task baselines");
  }
  const result = await tx.revisionBootstrapRun.updateMany({
    where: { id: run.id, version: run.version },
    data: { status: "COMPLETE", counts, checksum: digest.digest("hex"), version: { increment: 1 } },
  });
  if (result.count !== 1) throw new Error("Workload bootstrap changed concurrently");
  return tx.revisionBootstrapRun.findUniqueOrThrow({ where: { id: run.id } });
}

export async function recordNewTaskRevisionsTx(tx: Tx, tasks: readonly BaselineTask[]) {
  if (!tasks.length || !(await requireWorkloadPlanningReady(tx)).ok) return;
  await tx.taskPlanRevision.createMany({ data: tasks.map((task) => {
    const day = dbDay(todayVN(task.createdAt));
    return {
      taskId: task.id, proposedFrom: day, activatedOn: day, validFrom: day,
      plannedStartOn: task.plannedStartOn, plannedEndOn: task.plannedEndOn, workTypeCode: task.workTypeCode,
      participantsSnapshot: [], basePlanningVersion: task.planningVersion, baseRelevantSnapshot: relevantSnapshot(task),
      status: "APPLIED", provenance: "NEW_TASK",
    };
  }) });
}

/** Called after the native Task CAS. Its row lock is held until both projections commit. */
export async function recordNativeTaskPlanRevisionTx(tx: Tx, task: BaselineTask, on = todayVN(task.updatedAt)) {
  const ready = await requireWorkloadPlanningReady(tx);
  if (!ready.ok) return;
  const day = dbDay(on);
  const previous = await tx.taskPlanRevision.findFirst({
    where: { taskId: task.id, status: "APPLIED", validTo: null },
    orderBy: { validFrom: "desc" },
  });
  if (previous?.validFrom && previous.validFrom > day) throw new Error("Stage A task plan predates the current official revision");
  const data = {
    plannedStartOn: task.plannedStartOn, plannedEndOn: task.plannedEndOn, workTypeCode: task.workTypeCode,
    basePlanningVersion: task.planningVersion, baseRelevantSnapshot: relevantSnapshot(task),
  };
  if (previous?.validFrom?.getTime() === day.getTime()) {
    await tx.taskPlanRevision.update({ where: { id: previous.id }, data: { ...data, version: { increment: 1 } } });
    return;
  }
  if (previous) {
    await tx.taskPlanRevision.update({
      where: { id: previous.id }, data: { validTo: dbDay(addDays(on, -1)), version: { increment: 1 } },
    });
  }
  await tx.taskPlanRevision.create({ data: {
    ...data, taskId: task.id, proposedFrom: day, activatedOn: day, validFrom: day,
    participantsSnapshot: previous?.participantsSnapshot ?? Prisma.JsonNull,
    status: "APPLIED", provenance: "PROPOSAL",
  } });
}
