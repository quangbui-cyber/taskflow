import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { assertTaskAccess, isValidActiveAssignee } from "../taskAccess";
import { loadWorkloadProgramForTask, requireWorkloadPlanningActor } from "./access";
import { dependencyConflict, MAX_TIMELINE_EDGES } from "./dependencies";
import { estimateTaskEffort } from "./coverage";
import { isTaskPlanPatch } from "./drafts";
import { calculateWorkload, summarizeWorkload } from "./engine";
import { loadCompanyWorkloadInputs, type CompanyWorkloadInputs } from "./loadData";
import { evaluateMilestoneConstraints } from "./milestoneConstraints";
import { normalizeTaskExecutionParty } from "./taskExecutionParty";
import { inWorkloadTransaction, type WorkloadWriteDb } from "./programMutation";
import { isoToDateVN, todayVN } from "./timelineDates";
import type { WorkloadIntensity, WorkloadRole, WorkloadTaskEffortOverride } from "./types";
import { workloadDate, workloadDay, workloadFailure, workloadId, workloadInterval } from "./validation";
import { toWorkCalendar } from "./workCalendar";

type Tx = Prisma.TransactionClient;
type Session = { id: string };
type TaskDay = CompanyWorkloadInputs["taskDays"][number];
type DraftPatch = {
  plannedStartOn?: string | null;
  plannedEndOn?: string | null;
  workTypeCode?: string | null;
  executionParty?: string;
  externalPartyName?: string | null;
  participants?: {
    userId: string; role: WorkloadRole; intensity: WorkloadIntensity;
    templateOverrideId: string | null; overrideReason: string | null;
    intervals: WorkloadTaskEffortOverride[];
  }[];
};
type PreviewChange = { id: string; taskId: string; effectiveOn: string; patch: unknown; version?: number };
type Parsed = Omit<PreviewChange, "patch"> & { patch: DraftPatch };
type PreviewRequest = { changes: readonly PreviewChange[]; selectedIds: readonly string[]; from: string; to: string; asOf: Date };

export function workloadPreviewHash(value: unknown) {
  const encoded = JSON.stringify(value, (_key, item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)));
  });
  return createHash("sha256").update(encoded).digest("hex");
}

export function summarizePreviewChange(
  before: Parameters<typeof calculateWorkload>[0], after: Parameters<typeof calculateWorkload>[0], userIds: readonly string[],
) {
  const previous = calculateWorkload(before);
  const proposal = calculateWorkload(after);
  function userWorkload(result: ReturnType<typeof calculateWorkload>, userId: string) {
    return summarizeWorkload({
      ...result,
      daily: result.daily.filter((row) => row.userId === userId),
      capacities: result.capacities.filter((row) => row.userId === userId),
    }, "day");
  }
  return {
    coverage: proposal.coverage.status,
    comparison: [...new Set(userIds)].sort().map((userId) => ({ userId,
      before: userWorkload(previous, userId), proposed: userWorkload(proposal, userId),
    })),
  };
}

function appliedPatchDays(data: CompanyWorkloadInputs, changes: readonly Parsed[]) {
  const byTask = new Map(changes.map((row) => [row.taskId, row]));
  const capacity = new Map(data.capacityDays.map((row) => [JSON.stringify([row.userId, row.on]), row.level]));
  const result = data.taskDays.filter((row) => {
    const change = byTask.get(row.taskId);
    return !change || row.on < change.effectiveOn;
  });
  for (const row of data.previewTaskDays) {
    const change = byTask.get(row.taskId);
    if (!change || row.on < change.effectiveOn) continue;
    const start = change.patch.plannedStartOn === undefined ? row.plannedStartOn : change.patch.plannedStartOn;
    const end = change.patch.plannedEndOn === undefined ? row.plannedEndOn : change.patch.plannedEndOn;
    if (start && end ? row.on < start || row.on > end : row.on !== change.effectiveOn) continue;
    const people: TaskDay["people"] = change.patch.participants === undefined ? row.people : [
      ...(row.assignee && !change.patch.participants.some(({ userId }) => userId === row.assignee!.userId) ? [row.assignee] : []),
      ...change.patch.participants.map((person) => {
        const interval = person.intervals.find(({ startsOn, endsOn }) => startsOn <= row.on && row.on <= endsOn);
        return {
          userId: person.userId, role: person.role, intensity: interval?.intensity ?? person.intensity,
          hasStaffHistory: !!capacity.get(JSON.stringify([person.userId, row.on])),
          ...(person.templateOverrideId ? { templateOverride: { templateId: person.templateOverrideId, reason: person.overrideReason } } : {}),
          ...(interval?.overrideRate != null && interval.reason?.trim() ? { overrideRate: interval.overrideRate } : {}),
        };
      }),
    ];
    result.push({
      ...row, planned: !!start && !!end, people,
      executionParty: normalizeTaskExecutionParty(change.patch.executionParty, change.patch.externalPartyName)?.executionParty ?? row.executionParty,
      workTypeCode: change.patch.workTypeCode === undefined ? row.workTypeCode : change.patch.workTypeCode,
    });
  }
  return result;
}

function validateSelection(input: PreviewRequest) {
  if (!input.changes.length || input.changes.length > 150 || !input.selectedIds.length ||
    new Set(input.selectedIds).size !== input.selectedIds.length || !input.selectedIds.every(workloadId) ||
    !workloadInterval({ startsOn: input.from, endsOn: input.to }) || !Number.isFinite(input.asOf.getTime())) return null;
  const selected = new Set(input.selectedIds);
  const changes = input.changes.filter(({ id }) => selected.has(id)).sort((a, b) => a.id.localeCompare(b.id));
  if (changes.length !== selected.size || new Set(changes.map(({ id }) => id)).size !== changes.length ||
    new Set(changes.map(({ taskId }) => taskId)).size !== changes.length || changes.some((row) => !workloadId(row.taskId) ||
      !workloadInterval({ startsOn: row.effectiveOn, endsOn: input.to }) ||
      row.effectiveOn < input.from || row.effectiveOn < todayVN(input.asOf) || !isTaskPlanPatch(row.patch))) return null;
  return changes as Parsed[];
}

async function planningConflicts(tx: Tx, changes: readonly Parsed[], data: CompanyWorkloadInputs) {
  const taskIds = changes.map(({ taskId }) => taskId);
  const byTask = new Map(changes.map((row) => [row.taskId, row]));
  const [edges, constraints] = await Promise.all([
    tx.taskDependency.findMany({
      where: { OR: [{ predecessorId: { in: taskIds } }, { successorId: { in: taskIds } }] },
      take: MAX_TIMELINE_EDGES + 1, orderBy: { id: "asc" }, include: { calendarVersion: true },
    }),
    tx.milestoneTaskConstraint.findMany({ where: { taskId: { in: taskIds } }, take: MAX_TIMELINE_EDGES + 1,
      orderBy: { id: "asc" }, include: { milestone: { select: { id: true, onDate: true, isFixed: true, version: true } } } }),
  ]);
  if (edges.length > MAX_TIMELINE_EDGES || constraints.length > MAX_TIMELINE_EDGES) throw new Error("Preview dependency scope is too large");
  const endpointIds = [...new Set(edges.flatMap((edge) => [edge.predecessorId, edge.successorId]))];
  const start = workloadDate(changes.map(({ effectiveOn }) => effectiveOn).sort()[0]);
  const finish = workloadDate(changes.map(({ effectiveOn }) => effectiveOn).sort().at(-1)!);
  const related = await tx.taskPlanRevision.findMany({
    where: { taskId: { in: endpointIds }, status: "APPLIED", validFrom: { lte: finish },
      OR: [{ validTo: null }, { validTo: { gte: start } }] },
    take: MAX_TIMELINE_EDGES * 2 + 1, orderBy: [{ validFrom: "desc" }, { id: "asc" }],
    select: { id: true, version: true, taskId: true, plannedStartOn: true, plannedEndOn: true, validFrom: true, validTo: true },
  });
  if (related.length > MAX_TIMELINE_EDGES * 2) throw new Error("Preview dependency history is too large");
  const relatedById = Map.groupBy(related, ({ taskId }) => taskId);
  const bases = new Map(data.previewTaskDays.map((row) => [JSON.stringify([row.taskId, row.on]), row]));
  function proposed(taskId: string, on: string) {
    const basis = bases.get(JSON.stringify([taskId, on]));
    const date = workloadDate(on);
    const side = relatedById.get(taskId)?.find(({ validFrom, validTo }) =>
      validFrom && validFrom <= date && (!validTo || validTo >= date));
    const baseStart = basis?.plannedStartOn ?? (side?.plannedStartOn ? workloadDay(side.plannedStartOn) : null);
    const baseEnd = basis?.plannedEndOn ?? (side?.plannedEndOn ? workloadDay(side.plannedEndOn) : null);
    const change = byTask.get(taskId);
    const patch = change && change.effectiveOn <= on ? change.patch : null;
    return { taskId,
      plannedStartOn: patch?.plannedStartOn === undefined ? baseStart : patch.plannedStartOn,
      plannedEndOn: patch?.plannedEndOn === undefined ? baseEnd : patch.plannedEndOn,
    };
  }
  const conflicts: { changeId: string; code: string }[] = [];
  for (const row of constraints) {
    const change = byTask.get(row.taskId)!;
    if (change.patch.plannedStartOn === undefined) continue;
    const issues = evaluateMilestoneConstraints(proposed(row.taskId, change.effectiveOn),
      { ...row.milestone, onDate: workloadDay(row.milestone.onDate) }, [row]);
    for (const issue of issues) conflicts.push({ changeId: change.id, code: issue.kind });
  }
  for (const edge of edges) {
    const before = byTask.get(edge.predecessorId);
    const after = byTask.get(edge.successorId);
    const relevant = [before, after].filter((row): row is Parsed => !!row && row.patch.plannedStartOn !== undefined);
    for (const change of relevant) {
      const on = change.effectiveOn;
      const conflict = dependencyConflict(proposed(edge.predecessorId, on), proposed(edge.successorId, on),
        edge, toWorkCalendar(edge.calendarVersion));
      if (conflict) conflicts.push({ changeId: change.id, code: conflict.kind });
    }
  }
  return { conflicts, versionEvidence: [
    edges.map(({ id, version }) => [id, version]),
    constraints.map(({ id, version, milestone }) => [id, version, milestone.version]),
    related.map(({ id, version }) => [id, version]),
  ] };
}

export function previewChanges(db: WorkloadWriteDb, session: Session, input: PreviewRequest) {
  const changes = validateSelection(input);
  if (!changes) return Promise.resolve(workloadFailure.INVALID);
  return inWorkloadTransaction(db, async (tx) => {
    const access = await requireWorkloadPlanningActor(tx, session);
    if (!access.ok) return access;
    const { actor } = access;
    const stamps = [];
    const warnings: { changeId: string; code: string }[] = [];
    const userIds = new Set<string>();
    for (const change of changes) {
      const native = await assertTaskAccess(tx, actor, change.taskId, "EDIT");
      if (!("task" in native)) return workloadFailure.FORBIDDEN;
      const { task } = native;
      const program = await loadWorkloadProgramForTask(tx, task);
      if (!program) return workloadFailure.FORBIDDEN;
      if (task.assigneeId) userIds.add(task.assigneeId);
      for (const { userId } of change.patch.participants ?? []) {
        if (!await isValidActiveAssignee(tx, task.owner, userId)) return workloadFailure.FORBIDDEN;
        userIds.add(userId);
      }
      if (task.dueDate && change.patch.plannedEndOn && change.patch.plannedEndOn > isoToDateVN(task.dueDate.toISOString())) {
        warnings.push({ changeId: change.id, code: "COMMITMENT" });
      }
      stamps.push({ taskId: task.id, planVersion: task.planningVersion, programId: program.id, programVersion: program.version,
        commitment: task.dueDate?.toISOString() ?? null });
    }
    const ids = changes.map(({ taskId }) => taskId);
    const data = await loadCompanyWorkloadInputs(tx, session, { from: input.from, to: input.to, asOf: input.asOf,
      prepareOfficial: false, previewTaskIds: ids, previewUserIds: [...userIds],
    });
    if (!data.ok) return data;
    const affected = data.previewTaskDays;
    if (changes.some((row) => !affected.some(({ taskId, on }) => row.taskId === taskId && row.effectiveOn === on))) {
      return workloadFailure.STALE;
    }
    for (const row of affected) for (const { userId } of row.people) if (userId) userIds.add(userId);
    const proposedTaskDays = appliedPatchDays(data, changes);
    const { conflicts, versionEvidence } = await planningConflicts(tx, changes, data);
    const changedPrograms = new Set(stamps.map(({ programId }) => programId));
    const coverageResult = calculateWorkload({
      ...data, taskDays: proposedTaskDays.filter(({ programId }) => changedPrograms.has(programId)),
      responsibilityDays: data.responsibilityDays.filter(({ programId }) => changedPrograms.has(programId)),
    });
    const delta = summarizePreviewChange(data, { ...data, taskDays: proposedTaskDays }, [...userIds]);
    const estimates = changes.map(({ id, taskId }) => ({ changeId: id, before: estimateTaskEffort(data, taskId),
      proposed: estimateTaskEffort({ ...data, taskDays: proposedTaskDays }, taskId) }));
    const hash = workloadPreviewHash({
      actor: { id: actor.id, role: actor.role, teams: [...actor.managedTeamIds].sort(), programs: [...actor.coordinatedProgramIds].sort() },
      changes, dates: [input.from, input.to, todayVN(input.asOf)], stamps, versionEvidence,
      revisionIds: [...new Set(affected.map(({ revisionId }) => revisionId))].sort(), policyVersions: data.policyVersions,
      configuration: affected.map(({ taskId, on, calendar, status, executionParty }) => [taskId, on, calendar?.versionId, status, executionParty]),
      comparison: delta.comparison, estimates, conflicts, warnings,
    });
    return { ok: true as const, value: { hash, coverage: coverageResult.coverage.status, conflicts, warnings,
      label: "PROPOSED" as const, comparison: delta.comparison, estimates, missing: coverageResult.coverage.missingCategories } };
  });
}
