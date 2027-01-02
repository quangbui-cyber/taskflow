import type { Prisma } from "@prisma/client";
import { isISODate } from "./timelineDates";
import { workloadDate, workloadId } from "./validation";

/** Read an official business date without changing it or falling back to the native task. */
export async function resolveAppliedPlanAt(db: Prisma.TransactionClient, taskId: string, on: string) {
  if (!workloadId(taskId) || !isISODate(on)) return null;
  const date = workloadDate(on);
  return db.taskPlanRevision.findFirst({ where: { taskId, status: "APPLIED",
    validFrom: { lte: date }, OR: [{ validTo: null }, { validTo: { gte: date } }],
  }, orderBy: [{ validFrom: "desc" }, { id: "asc" }] });
}

export async function resolveApprovedForecastPlanAt(db: Prisma.TransactionClient, taskId: string, on: string) {
  if (!workloadId(taskId) || !isISODate(on)) return null;
  const revision = await db.taskPlanRevision.findFirst({ where: { taskId, status: "APPROVED_FUTURE", proposedFrom: { lte: workloadDate(on) } },
    orderBy: [{ proposedFrom: "desc" }, { id: "asc" }] });
  return revision ? { revision, label: "PLANNED_NOT_APPLIED" as const } : null;
}
