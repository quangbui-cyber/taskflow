import { workloadPlanningEnabled } from "../features";
import { applyDueHandovers, workloadWorkerInput, type WorkloadWorkerOptions } from "./handoverWorker";
import { inWorkloadTransaction, type WorkloadWriteDb } from "./programMutation";
import { activateDueRevisionTx } from "./revisionActivation";
import { requireWorkloadPlanningReady } from "./revisionBootstrap";
import { workloadDay } from "./validation";

export async function applyDuePlanningRevisions(db: WorkloadWriteDb, options: WorkloadWorkerOptions = {}) {
  const { now, date, batchSize } = workloadWorkerInput(options);
  const counts = { applied: 0, needsReview: 0, deferred: 0 };
  if (!workloadPlanningEnabled() || !(await requireWorkloadPlanningReady(db)).ok) return counts;

  const due = await db.$queryRaw<{ taskId: string }[]>`
    SELECT "taskId" FROM "TaskPlanRevision"
    WHERE status = 'APPROVED_FUTURE' AND "proposedFrom" <= ${date}
    GROUP BY "taskId" ORDER BY MIN("proposedFrom"), "taskId" LIMIT ${batchSize}
  `;
  for (const { taskId } of due) {
    const result = await inWorkloadTransaction(db, (tx) => activateDueRevisionTx(tx, {
      taskId, asOf: now, activationKey: "worker:" + workloadDay(date),
    }));
    if (result.status === "APPLIED") counts.applied++;
    else if (result.status === "NEEDS_REVIEW") counts.needsReview++;
    else counts.deferred++;
  }
  return counts;
}

export async function runWorkloadWorker(db: WorkloadWriteDb, options: WorkloadWorkerOptions = {}) {
  const { now, batchSize } = workloadWorkerInput(options);
  const handovers = await applyDueHandovers(db, { now, batchSize });
  const revisions = await applyDuePlanningRevisions(db, { now, batchSize });
  return { handovers, revisions };
}
