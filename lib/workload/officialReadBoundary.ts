import { workloadPlanningEnabled } from "../features";
import { inWorkloadTransaction, type WorkloadWriteDb } from "./programMutation";
import { activateDueRevisionTx } from "./revisionActivation";
import { requireWorkloadPlanningReady } from "./revisionBootstrap";
import { lockWorkloadSettingsTx } from "./settings";
import { todayVN } from "./timelineDates";
import { workloadDate, workloadId } from "./validation";

/** Call with server-scoped task IDs and the server's current clock before official reads. */
export function ensureOfficialPlanningSnapshot(db: WorkloadWriteDb, input: { taskIds: readonly string[]; asOf: Date }) {
  if (!workloadPlanningEnabled() || !input.taskIds.length) return Promise.resolve([]);
  const ids = [...new Set(input.taskIds)].sort();
  if (ids.length > 2_000 || !ids.every(workloadId) || !Number.isFinite(input.asOf.getTime())) {
    throw new Error("Invalid official planning snapshot scope");
  }
  return inWorkloadTransaction(db, async (tx) => {
    if (!(await requireWorkloadPlanningReady(tx)).ok) return [];
    const on = todayVN(input.asOf);
    const where = { taskId: { in: ids }, status: "APPROVED_FUTURE" as const, proposedFrom: { lte: workloadDate(on) } };
    if (!await tx.taskPlanRevision.findFirst({ where, select: { id: true } })) return [];
    await lockWorkloadSettingsTx(tx);
    const due = await tx.taskPlanRevision.findMany({ where, select: { taskId: true }, distinct: ["taskId"], orderBy: { taskId: "asc" } });
    const results = [];
    for (const { taskId } of due) results.push(await activateDueRevisionTx(tx, { taskId, asOf: input.asOf, activationKey: "official:" + on }));
    return results;
  });
}
