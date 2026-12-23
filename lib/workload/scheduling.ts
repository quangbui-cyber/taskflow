import { Prisma } from "@prisma/client";
import { assertTaskAccess } from "../taskAccess";
import { requireWorkloadPlanningActor } from "./access";
import { checkDependencyGraph, dependencyMinimum, isDependencyProposalPatch,
  MAX_TIMELINE_EDGES, MAX_TIMELINE_TASKS, type DependencyProposalPatch } from "./dependencies";
import { createTaskPlanProposal } from "./drafts";
import { evaluateMilestoneConstraints } from "./milestoneConstraints";
import { previewChanges } from "./preview";
import { inWorkloadTransaction, type WorkloadWriteDb } from "./programMutation";
import { resolveAppliedPlanAt } from "./revisionResolver";
import { addDays, diffDays, isISODate, isoToDateVN, todayVN } from "./timelineDates";
import { workloadDate, workloadDay, workloadFailure, workloadId } from "./validation";
import { toWorkCalendar } from "./workCalendar";

type Tx = Prisma.TransactionClient;
type Actor = { id: string; role: string };
type Schedule = { taskId: string; plannedStartOn: string | null; plannedEndOn: string | null };
type ChainInput = {
  rootTaskId: string;
  plannedStartOn: string;
  plannedEndOn: string;
  effectiveOn: string;
  asOf?: Date;
  alternative?: { kind: "RESOURCE" | "PARALLEL" | "SCOPE"; assumption: string };
};
const tooLarge = { ok: false as const, code: "LIMIT" as const, message: "Chuỗi phụ thuộc vượt giới hạn xem trước." };
const restricted = { ok: false as const, code: "RESTRICTED_EDGE" as const, message: "Chuỗi có liên kết cần thêm quyền nguồn." };
const cycle = { ok: false as const, code: "CYCLE" as const, message: "Phụ thuộc tạo vòng lặp." };

async function descendants(tx: Tx, rootId: string, ignoreEdgeId: string | null = null) {
  return tx.$queryRaw<{ id: string }[]>(Prisma.sql`
    WITH RECURSIVE reachable(id) AS (
      SELECT ${rootId}::text
      UNION
      SELECT d."successorId" FROM "TaskDependency" d JOIN reachable r ON r.id = d."predecessorId"
      WHERE (${ignoreEdgeId}::text IS NULL OR d.id <> ${ignoreEdgeId})
    )
    SELECT id FROM reachable LIMIT ${MAX_TIMELINE_TASKS + 1}
  `);
}

/** Validate current edge identity, scope and graph before writing a proposal or an approved edge. */
export async function validateDependencyProposalTx(
  tx: Tx, actor: Actor, patch: DependencyProposalPatch, effectiveOn: string, action: "VIEW" | "EDIT",
) {
  if (!isDependencyProposalPatch(patch) || !isISODate(effectiveOn)) return workloadFailure.INVALID;
  const [predecessor, successor] = await Promise.all([
    assertTaskAccess(tx, actor, patch.predecessorId, "VIEW"),
    assertTaskAccess(tx, actor, patch.successorId, action),
  ]);
  if (!("task" in predecessor) || !("task" in successor)) return restricted;
  const edge = patch.edgeId ? await tx.taskDependency.findUnique({ where: { id: patch.edgeId } }) : null;
  if (patch.edgeId && (!edge || edge.predecessorId !== patch.predecessorId || edge.successorId !== patch.successorId ||
    edge.version !== patch.expectedEdgeVersion)) return workloadFailure.STALE;
  if (patch.operation === "DELETE_DEPENDENCY") return { ok: true as const, edge, task: successor.task };
  if (await tx.task.findFirst({ where: { parentTaskId: { in: [patch.predecessorId, patch.successorId] } }, select: { id: true } })) {
    return { ...workloadFailure.INVALID, message: "Việc có bước không nối phụ thuộc được" };
  }
  const calendar = await tx.workCalendarVersion.findUnique({ where: { id: patch.calendarVersionId } });
  if (!calendar || (calendar.projectId !== successor.task.projectId && calendar.projectId !== predecessor.task.projectId) ||
    calendar.effectiveFrom > workloadDate(effectiveOn) || !toWorkCalendar(calendar)) return workloadFailure.INVALID;
  const duplicate = await tx.taskDependency.findUnique({ where: { predecessorId_successorId_type: {
    predecessorId: patch.predecessorId, successorId: patch.successorId, type: patch.type,
  } } });
  if (duplicate && duplicate.id !== patch.edgeId) return workloadFailure.STALE;
  const reachable = await descendants(tx, patch.successorId, patch.edgeId);
  if (reachable.length > MAX_TIMELINE_TASKS) return tooLarge;
  if (reachable.some(({ id }) => id === patch.predecessorId)) return cycle;
  return { ok: true as const, edge, task: successor.task };
}

export function proposeDependencyChange(db: WorkloadWriteDb, session: { id: string }, input: {
  patch: unknown; effectiveOn: string; expectedPlanningVersion: number; requestKey: string;
}) {
  const { patch, effectiveOn } = input;
  if (!isDependencyProposalPatch(patch) || !isISODate(effectiveOn) || effectiveOn < todayVN()) {
    return Promise.resolve(workloadFailure.INVALID);
  }
  return inWorkloadTransaction(db, async (tx) => {
    const access = await requireWorkloadPlanningActor(tx, session);
    if (!access.ok) return access;
    const checked = await validateDependencyProposalTx(tx, access.actor, patch, effectiveOn, "VIEW");
    if (!checked.ok) return checked;
    return createTaskPlanProposal(tx, session, { ...input, taskId: patch.successorId, patch });
  });
}

function revisionPlan(taskId: string, row: Awaited<ReturnType<typeof resolveAppliedPlanAt>>): Schedule {
  return { taskId, plannedStartOn: row?.plannedStartOn ? workloadDay(row.plannedStartOn) : null,
    plannedEndOn: row?.plannedEndOn ? workloadDay(row.plannedEndOn) : null };
}

export function proposeChainChanges(db: WorkloadWriteDb, session: { id: string }, input: ChainInput) {
  const asOf = input.asOf ?? new Date();
  if (!workloadId(input.rootTaskId) || !Number.isFinite(asOf.getTime()) ||
    !isISODate(input.plannedStartOn) || !isISODate(input.plannedEndOn) || !isISODate(input.effectiveOn) ||
    input.plannedEndOn < input.plannedStartOn || input.effectiveOn < todayVN(asOf) ||
    diffDays(input.plannedStartOn, input.plannedEndOn) >= 366 ||
    input.alternative && (!["RESOURCE", "PARALLEL", "SCOPE"].includes(input.alternative.kind) ||
      typeof input.alternative.assumption !== "string" || !input.alternative.assumption.trim() || input.alternative.assumption.length > 500)) {
    return Promise.resolve(workloadFailure.INVALID);
  }
  return inWorkloadTransaction(db, async (tx) => {
    const access = await requireWorkloadPlanningActor(tx, session);
    if (!access.ok) return access;
    const root = await assertTaskAccess(tx, access.actor, input.rootTaskId, "EDIT");
    if (!("task" in root)) return workloadFailure.FORBIDDEN;
    const rows = await descendants(tx, input.rootTaskId);
    const chainIds = rows.map(({ id }) => id);
    if (chainIds.length > MAX_TIMELINE_TASKS) return tooLarge;
    // Include incoming edges from tasks that stay in place. They can still constrain a move.
    const edges = await tx.taskDependency.findMany({
      where: { successorId: { in: chainIds } }, take: MAX_TIMELINE_EDGES + 1, orderBy: { id: "asc" },
      include: { calendarVersion: true },
    });
    const all = [...new Set([...chainIds, ...edges.map(({ predecessorId }) => predecessorId)])];
    if (edges.length > MAX_TIMELINE_EDGES || all.length > MAX_TIMELINE_TASKS) return tooLarge;
    const rights = await Promise.all(all.map((taskId) => taskId === root.task.id ? root : assertTaskAccess(tx, access.actor, taskId, "VIEW")));
    if (rights.some((item) => !("task" in item))) return restricted;
    const graph = checkDependencyGraph(all, edges);
    if (graph !== "OK") return graph === "CYCLE" ? cycle : tooLarge;

    const dates = await Promise.all(all.map(async (taskId) => revisionPlan(taskId,
      await resolveAppliedPlanAt(tx, taskId, input.effectiveOn))));
    const baseline = new Map(dates.map((row) => [row.taskId, row]));
    const planned = new Map(baseline);
    const chain = new Set(chainIds);
    const incoming = Map.groupBy(edges, ({ successorId }) => successorId);
    const outgoing = Map.groupBy(edges, ({ predecessorId }) => predecessorId);
    const remaining = new Map(all.map((id) => [id, incoming.get(id)?.length ?? 0]));
    const queue = all.filter((id) => remaining.get(id) === 0);
    const conflicts: { taskId: string; code: string }[] = [];
    for (let cursor = 0; cursor < queue.length; cursor++) {
      const id = queue[cursor];
      const old = baseline.get(id)!;
      if (chain.has(id)) {
        const rootPlan = id === input.rootTaskId;
        const initial = rootPlan ? { ...old, plannedStartOn: input.plannedStartOn, plannedEndOn: input.plannedEndOn } : old;
        let start = initial.plannedStartOn;
        let end = initial.plannedEndOn;
        if (!start || !end) {
          conflicts.push({ taskId: id, code: "MISSING_PLAN" });
        } else {
          const span = diffDays(start, end);
          for (const edge of incoming.get(id) ?? []) {
            const upstream = planned.get(edge.predecessorId)!;
            const minimum = dependencyMinimum(upstream, edge, toWorkCalendar(edge.calendarVersion));
            if (!minimum) {
              conflicts.push({ taskId: id, code: upstream.plannedStartOn && upstream.plannedEndOn ? "MISSING_CALENDAR" : "MISSING_PLAN" });
              continue;
            }
            const bound = edge.type[1] === "F" ? addDays(minimum, -1 - span) : minimum;
            if (bound <= start) continue;
            if (rootPlan) conflicts.push({ taskId: id, code: "DEPENDENCY" });
            else {
              start = bound;
              end = addDays(start, span);
            }
          }
          planned.set(id, { taskId: id, plannedStartOn: start, plannedEndOn: end });
        }
      }
      for (const edge of outgoing.get(id) ?? []) {
        const next = remaining.get(edge.successorId)! - 1;
        remaining.set(edge.successorId, next);
        if (next === 0) queue.push(edge.successorId);
      }
    }
    const changed = all.flatMap((id) => {
      const before = baseline.get(id)!;
      const after = planned.get(id)!;
      return before.plannedStartOn === after.plannedStartOn && before.plannedEndOn === after.plannedEndOn
        ? [] : [{ taskId: id, before, after }];
    });
    const changedIds = new Set(changed.map(({ taskId }) => taskId));
    const constraints = await tx.milestoneTaskConstraint.findMany({
      where: { taskId: { in: [...changedIds] } }, include: { milestone: true }, take: MAX_TIMELINE_EDGES + 1,
    });
    if (constraints.length > MAX_TIMELINE_EDGES) return tooLarge;
    for (const row of constraints) {
      for (const issue of evaluateMilestoneConstraints(planned.get(row.taskId)!,
        { ...row.milestone, onDate: workloadDay(row.milestone.onDate) }, [row])) {
        conflicts.push({ taskId: row.taskId, code: issue.kind });
      }
    }
    const warnings = rights.flatMap((right) => {
      if (!("task" in right) || !right.task.dueDate || !changedIds.has(right.task.id)) return [];
      const end = planned.get(right.task.id)?.plannedEndOn;
      return end && end > isoToDateVN(right.task.dueDate.toISOString()) ? [{ taskId: right.task.id, code: "COMMITMENT" }] : [];
    });
    const window = [input.effectiveOn, ...changed.flatMap(({ before, after }) => [before.plannedEndOn, after.plannedEndOn])
      .filter((date): date is string => !!date)].sort();
    const to = window.at(-1)!;
    if (diffDays(input.effectiveOn, to) >= 366) return tooLarge;
    const changes = changed.map(({ taskId, after }) => ({ taskId, id: taskId, effectiveOn: input.effectiveOn,
      patch: { plannedStartOn: after.plannedStartOn, plannedEndOn: after.plannedEndOn } }));
    const delta = changes.length ? await previewChanges(tx, session, {
      changes, selectedIds: changes.map(({ id }) => id), from: input.effectiveOn, to, asOf,
    }) : null;
    if (delta && !delta.ok) return delta;
    return { ok: true as const, value: {
      changes: changed, conflicts, warnings, preview: delta?.value ?? null,
      alternative: input.alternative ? { kind: input.alternative.kind, assumption: input.alternative.assumption.trim() } : null,
    } };
  });
}
