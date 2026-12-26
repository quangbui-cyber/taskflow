import type { Prisma, TaskExecutionParty } from "@prisma/client";
import { isValidActiveAssignee } from "../taskAccess";
import { OPEN_TASK_STATUS_FILTER, TASK_EXECUTION_PARTIES } from "../types";
import type { WorkOwner } from "../workOwner";
import { isISODate } from "./timelineDates";
import { workloadDate } from "./validation";

export const externalTaskAssigneeRequired = "Hãy chọn người phụ trách nội bộ còn quyền trên công việc phía ngoài.";
export const externalTaskNeedsReassignment = "Hãy bàn giao công việc phía ngoài đang mở trước khi thay đổi người phụ trách.";
export const executionPartyProposalRequired = "Đổi bên thực hiện qua đề xuất kế hoạch.";

export function normalizeTaskExecutionParty(party: unknown, inputName?: unknown) {
  if (typeof party !== "string" || !TASK_EXECUTION_PARTIES.some(({ key }) => key === party)) return null;
  if (inputName != null && typeof inputName !== "string") return null;
  const externalPartyName = (typeof inputName === "string" ? inputName.trim() : "") || null;
  if (externalPartyName && (party === "COMPANY" || externalPartyName.length > 160)) return null;
  return { executionParty: party as TaskExecutionParty, externalPartyName };
}

export function taskExecutionPartyAt(revision: { executionParty: TaskExecutionParty | null; externalPartyName: string | null } | null) {
  return normalizeTaskExecutionParty(revision?.executionParty, revision?.externalPartyName)
    ?? { executionParty: "COMPANY" as const, externalPartyName: null };
}

export function isExternalExecutionParty(party: TaskExecutionParty) {
  return party !== "COMPANY";
}

export async function hasExternalTaskAssigneeIssue(
  tx: Prisma.TransactionClient, owner: WorkOwner, party: TaskExecutionParty, assigneeId: string | null,
) {
  if (!isExternalExecutionParty(party)) return false;
  if (!assigneeId) return true;
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${assigneeId} FOR SHARE`;
  return !await isValidActiveAssignee(tx, owner, assigneeId);
}

export async function hasOpenExternalAssignment(db: Prisma.TransactionClient, assigneeId: string, projectId?: string) {
  return !!await db.task.findFirst({ where: { assigneeId, projectId, executionParty: { not: "COMPANY" }, status: OPEN_TASK_STATUS_FILTER },
    select: { id: true } });
}

export async function resolveExecutionPartyAt(db: Prisma.TransactionClient, taskId: string, on: string) {
  if (!isISODate(on)) return taskExecutionPartyAt(null);
  const evidenced = await db.taskPlanRevision.findFirst({
    where: { taskId, status: "APPLIED", validFrom: { lte: workloadDate(on) }, executionParty: { not: null } },
    select: { executionParty: true, externalPartyName: true },
    orderBy: [{ validFrom: "desc" }, { id: "asc" }],
  });
  return taskExecutionPartyAt(evidenced);
}
