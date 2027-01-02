import { extendParentRange, isOutsideParentRange, rollupOfSteps } from "./stepHierarchy";
import { lockWorkloadSettingsTx } from "./settings";
import { lockStepParentTx } from "./taskStepsService";
import { summarizeSteps } from "./taskSteps";
import { randomUUID } from "node:crypto";
import { Prisma, type ProjectMilestone, type PrismaClient, type TaskDependency, type TaskTimelineGroup } from "@prisma/client";
import { workloadPlanningEnabled } from "../features";
import { ensureOfficialPlanningSnapshot } from "./officialReadBoundary";
import { inWorkloadTransaction, type WorkloadWriteDb } from "./programMutation";
import { MAX_TIMELINE_EDGES, MAX_TIMELINE_TASKS, checkDependencyGraph, dependencyConflict } from "./dependencies";
import { evaluateMilestoneConstraints, readMilestoneConstraints } from "./milestoneConstraints";
import type {
  ActionResult, CalendarInput, DependencyDTO, DependencyInput, GroupInput, MilestoneDTO, MilestoneInput,
  PlanPatch, PlanPreviewDTO, ProjectTimelineDTO, TimelineConflictDTO, WorkCalendarDTO,
} from "./stageAContract";
import { readTaskPlanWithParentDates, saveTaskPlanCoreTx, toTaskPlanDTO, validatePlanRange, withParentDates } from "./taskPlan";
import { projectTaskAccess, projectTimelineAccess, stageADirectWritesEnabled, type TimelineActor, type TimelineTx } from "./timelineAccess";
import { diffDays, isoToDateVN, isISODate, todayVN } from "./timelineDates";
import { MAX_WORKING_LAG, normalizeCalendar, resolveCalendar, toWorkCalendar } from "./workCalendar";

export const timelineForbidden = { ok: false, code: "FORBIDDEN", message: "Bạn không có quyền thao tác trên dự án này" } as const;
const stale = { ok: false, code: "STALE", message: "Dữ liệu đã thay đổi. Hãy tải lại" } as const;
const invalid = { ok: false, code: "INVALID", message: "Dữ liệu lịch không hợp lệ" } as const;
const tooLarge = { ok: false, code: "UNAVAILABLE", message: "Lịch vượt phạm vi xử lý" } as const;
const missingCalendar = { ok: false, code: "UNAVAILABLE", message: "Chưa có lịch làm việc phù hợp" } as const;

export function timelineAudit(
  tx: TimelineTx, actor: TimelineActor, projectId: string, kind: string,
  before: Prisma.InputJsonObject | null, after: Prisma.InputJsonObject | null, sourceTaskId?: string,
) {
  return tx.timelineAudit.create({
    data: { actorId: actor.id, projectId, kind, sourceTaskId,
      before: before ?? Prisma.DbNull, after: after ?? Prisma.DbNull, idempotencyKey: randomUUID() },
  });
}

const day = (date: Date) => date.toISOString().slice(0, 10);
const milestoneDTO = (row: ProjectMilestone): MilestoneDTO => ({ ...row, onDate: day(row.onDate) });
const dependencyDTO = (row: TaskDependency): DependencyDTO => ({
  id: row.id, predecessorId: row.predecessorId, successorId: row.successorId,
  type: row.type, lagWorkingDays: row.lagWorkingDays, version: row.version,
});
function validVersion(expected?: number): expected is number {
  return typeof expected === "number" && Number.isInteger(expected) && expected >= 1 && expected < 2_147_483_647;
}

function summarizeTimelineSteps(tasks: readonly { id: string; parentTaskId: string | null; status: string; order: number }[]) {
  const byParent = new Map<string, { status: string }[]>();
  for (const task of tasks) {
    if (!task.parentTaskId) continue;
    const children = byParent.get(task.parentTaskId) ?? [];
    children.push(task);
    byParent.set(task.parentTaskId, children);
  }
  return tasks.filter((task) => task.parentTaskId || byParent.has(task.id))
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id)).map((task) => {
    const summary = summarizeSteps(task.id, byParent.get(task.id) ?? []);
    return { taskId: task.id, parentTaskId: task.parentTaskId, stepDone: summary.done, stepTotal: summary.total };
  });
}
async function readGraph(tx: TimelineTx, actor: TimelineActor, projectId: string, canEdit: boolean) {
  const tasks = await tx.task.findMany({ where: { projectId }, orderBy: { id: "asc" }, take: MAX_TIMELINE_TASKS + 1 });
  if (tasks.length > MAX_TIMELINE_TASKS) return null;
  const [edges, groups, milestones, constraints] = await Promise.all([
    tx.taskDependency.findMany({
      where: { predecessor: { projectId }, successor: { projectId } },
      include: { calendarVersion: true }, orderBy: { id: "asc" }, take: MAX_TIMELINE_EDGES + 1,
    }),
    tx.taskTimelineGroup.findMany({ where: { projectId }, orderBy: [{ sortOrder: "asc" }, { id: "asc" }], take: MAX_TIMELINE_TASKS + 1 }),
    tx.projectMilestone.findMany({ where: { projectId }, orderBy: [{ onDate: "asc" }, { id: "asc" }], take: MAX_TIMELINE_TASKS + 1 }),
    readMilestoneConstraints(tx, actor, projectId, MAX_TIMELINE_EDGES + 1),
  ]);
  if (edges.length > MAX_TIMELINE_EDGES || constraints.length > MAX_TIMELINE_EDGES ||
      groups.length > MAX_TIMELINE_TASKS || milestones.length > MAX_TIMELINE_TASKS) return null;
  const children = Map.groupBy(tasks.filter((task) => task.parentTaskId), (task) => task.parentTaskId);
  return {
    tasks, plans: tasks.map((task) => withParentDates(toTaskPlanDTO(task, canEdit), task, children.get(task.id) ?? [])),
    edges, groups, milestones: milestones.map(milestoneDTO), constraints,
  };
}

type Graph = NonNullable<Awaited<ReturnType<typeof readGraph>>>;

function graphConflicts(graph: Graph, patch?: PlanPreviewDTO["plan"]) {
  const plans = new Map(graph.plans.map((plan) => [plan.taskId, plan]));
  if (patch) plans.set(patch.taskId, patch);
  const result: TimelineConflictDTO[] = [];
  for (const plan of patch ? [patch] : plans.values()) {
    if (plan.plannedEndOn && plan.dueDate && plan.plannedEndOn > isoToDateVN(plan.dueDate)) {
      result.push({ kind: "DEADLINE", taskId: plan.taskId, message: "Kế hoạch vượt hạn cam kết" });
    }
  }
  for (const edge of graph.edges) {
    if (patch && patch.taskId !== edge.predecessorId && patch.taskId !== edge.successorId) continue;
    const before = plans.get(edge.predecessorId), after = plans.get(edge.successorId);
    if (!before || !after) continue;
    const conflict = dependencyConflict(before, after, edge, toWorkCalendar(edge.calendarVersion));
    if (conflict) result.push(conflict);
  }
  const milestones = new Map(graph.milestones.map((milestone) => [milestone.id, milestone]));
  for (const constraint of graph.constraints) {
    if (patch && patch.taskId !== constraint.taskId) continue;
    const plan = plans.get(constraint.taskId), milestone = milestones.get(constraint.milestoneId);
    if (!plan || !milestone) continue;
    if (evaluateMilestoneConstraints(plan, milestone, [constraint]).some((item) => item.kind === "FIXED_MILESTONE")) {
      result.push({
        kind: "FIXED_MILESTONE", taskId: plan.taskId, milestoneId: milestone.id, message: "Lịch xung đột với mốc cố định",
      });
    }
  }
  return result;
}

export async function getProjectTimeline(
  db: WorkloadWriteDb, actor: TimelineActor, input: { projectId: string; from: string; to: string },
): Promise<ActionResult<ProjectTimelineDTO>> {
  if (!isISODate(input.from) || !isISODate(input.to) || input.from > input.to || diffDays(input.from, input.to) > 366) return invalid;
  return inWorkloadTransaction(db, async (tx) => {
    const actorRow = await projectTimelineAccess(tx, actor, input.projectId);
    if (!actorRow) return timelineForbidden;
    const canEdit = stageADirectWritesEnabled();
    const clock = new Date();
    const asOf = todayVN(clock);
    if (workloadPlanningEnabled()) {
      const due = await tx.taskPlanRevision.findMany({
        where: { status: "APPROVED_FUTURE", proposedFrom: { lte: new Date(asOf + "T00:00:00Z") }, task: { projectId: input.projectId } },
        select: { taskId: true }, distinct: ["taskId"], take: MAX_TIMELINE_TASKS + 1,
      });
      if (due.length > MAX_TIMELINE_TASKS) return tooLarge;
      await ensureOfficialPlanningSnapshot(tx, { taskIds: due.map(({ taskId }) => taskId), asOf: clock });
    }
    const graph = await readGraph(tx, actor, input.projectId, canEdit);
    if (!graph) return tooLarge;
    const calendar = await resolveCalendar(tx, input.projectId, asOf);
    return { ok: true, data: {
      projectId: input.projectId, asOf, calendar, groups: graph.groups, milestones: graph.milestones,
      milestoneConstraints: graph.constraints, plans: graph.plans, dependencies: graph.edges.map(dependencyDTO),
      conflicts: graphConflicts(graph), canEditGroups: true, canEditStructure: canEdit, canEditCalendar: canEdit && actorRow.role === "ADMIN",
      taskSteps: summarizeTimelineSteps(graph.tasks),
    } };
  });
}

export async function previewOrSaveTaskPlan(
  db: WorkloadWriteDb, actor: TimelineActor, patch: PlanPatch, save: boolean,
): Promise<ActionResult<PlanPreviewDTO>> {
  if (workloadPlanningEnabled()) return { ok: false, code: "PLAN_APPROVAL_REQUIRED", message: "Thay đổi lịch qua đề xuất kế hoạch." };
  if (!validatePlanRange(patch.plannedStartOn, patch.plannedEndOn) ||
      (patch.extendParent !== undefined && typeof patch.extendParent !== "boolean")) return invalid;
  return inWorkloadTransaction(db, async (tx) => {
    const access = await projectTaskAccess(tx, actor, patch.taskId, true);
    if (!access?.projectId) return timelineForbidden;
    const projectId = access.projectId;
    if (save) {
      await lockWorkloadSettingsTx(tx);
      await lockStepParentTx(tx, access);
    }
    if (save && !await projectTimelineAccess(tx, actor, projectId, true)) return timelineForbidden;
    if (save) await tx.$queryRaw`SELECT id FROM "Task" WHERE id = ${patch.taskId} FOR UPDATE`;
    const current = save ? await projectTaskAccess(tx, actor, patch.taskId, true) : access;
    if (!current || current.projectId !== projectId) return timelineForbidden;
    const prior = await readTaskPlanWithParentDates(tx, current, true);
    if (prior.planningVersion !== patch.expectedPlanningVersion || prior.taskUpdatedAt !== patch.expectedTaskUpdatedAt) return stale;
    const graph = await readGraph(tx, actor, projectId, true);
    if (!graph) return tooLarge;
    if (patch.groupId != null && !graph.groups.some((g) => g.id === patch.groupId)) return invalid;
    const projected = {
      ...prior, plannedStartOn: patch.plannedStartOn, plannedEndOn: patch.plannedEndOn,
      groupId: patch.groupId === undefined ? prior.groupId : patch.groupId,
    };
    const conflicts = graphConflicts(graph, projected);
    if (!save) return { ok: true, data: { plan: projected, conflicts } };
    if (conflicts.some((conflict) => conflict.kind === "FIXED_MILESTONE")) {
      return { ...invalid, message: "Lịch vi phạm mốc cố định", conflicts };
    }
    const parent = current.parentTaskId ? graph.tasks.find(({ id }) => id === current.parentTaskId) : null;
    const parentPlan = parent ? graph.plans.find(({ taskId }) => taskId === parent.id) : null;
    let expansion: ReturnType<typeof extendParentRange> | null = null;
    if (parent && parentPlan?.parentDatesMode === "MANUAL" && parentPlan.plannedStartOn && parentPlan.plannedEndOn &&
        isOutsideParentRange(parentPlan, patch)) {
      if (patch.extendParent === undefined) {
        const rollup = rollupOfSteps(graph.tasks.filter(({ parentTaskId }) => parentTaskId === parent.id).map((step) => ({
          status: step.status,
          plannedStartOn: step.id === current.id ? patch.plannedStartOn : step.plannedStartOn && day(step.plannedStartOn),
          plannedEndOn: step.id === current.id ? patch.plannedEndOn : step.plannedEndOn && day(step.plannedEndOn),
        })));
        return { ok: false, code: "PARENT_RANGE", message: "Lịch bước nằm ngoài khoảng ngày việc cha",
          data: { parentTaskId: parent.id, ...rollup },
        };
      }
      if (patch.extendParent) {
        if (!await projectTaskAccess(tx, actor, parent.id, true)) return timelineForbidden;
        expansion = extendParentRange(parentPlan, patch);
        const parentConflicts = graphConflicts(graph, { ...parentPlan, ...expansion });
        if (parentConflicts.some(({ kind }) => kind === "FIXED_MILESTONE")) {
          return { ...invalid, message: "Lịch việc cha vi phạm mốc cố định", conflicts: parentConflicts };
        }
      }
    }
    const saved = await saveTaskPlanCoreTx(tx, patch, actor);
    if (!saved.ok) return saved;
    if (expansion && parent) {
      // Updating the shell can advance the parent's updatedAt. Read the CAS values again under the parent lock.
      const currentParent = await tx.task.findUniqueOrThrow({ where: { id: parent.id } });
      const widened = await saveTaskPlanCoreTx(tx, {
        taskId: parent.id, expectedPlanningVersion: currentParent.planningVersion,
        expectedTaskUpdatedAt: currentParent.updatedAt.toISOString(), ...expansion,
      }, actor);
      if (!widened.ok) throw new Error(widened.message);
      await timelineAudit(tx, actor, projectId, "PLAN_SAVED", parentPlan ?? null, {
        ...await readTaskPlanWithParentDates(tx, widened.data, true), reason: "EXTEND_PARENT_FOR_STEP", stepId: current.id,
      }, parent.id);
    }
    const plan = await readTaskPlanWithParentDates(tx, saved.data, true);
    await timelineAudit(tx, actor, projectId, "PLAN_SAVED", prior, plan, patch.taskId);
    return { ok: true, data: { plan, conflicts } };
  });
}

export function updateTaskPlanStageA(db: PrismaClient, actor: TimelineActor, patch: PlanPatch) {
  return previewOrSaveTaskPlan(db, actor, patch, true);
}

export async function saveDependencyStageA(db: WorkloadWriteDb, actor: TimelineActor, input: DependencyInput): Promise<ActionResult<DependencyDTO>> {
  if (workloadPlanningEnabled()) return { ok: false, code: "PLAN_APPROVAL_REQUIRED", message: "Thay đổi phụ thuộc qua đề xuất kế hoạch." };
  if (!["FS", "SS", "FF", "SF"].includes(input.type) || !Number.isInteger(input.lagWorkingDays) ||
      Math.abs(input.lagWorkingDays) > MAX_WORKING_LAG || (input.id && !validVersion(input.expectedVersion))) return invalid;
  return inWorkloadTransaction(db, async (tx) => {
    await lockWorkloadSettingsTx(tx);
    const successor = await projectTaskAccess(tx, actor, input.successorId, true);
    if (!successor?.projectId || !await projectTimelineAccess(tx, actor, successor.projectId, true)) return timelineForbidden;
    const projectId = successor.projectId;
    await tx.$queryRaw`SELECT id FROM "Task" WHERE id IN (${input.predecessorId}, ${input.successorId}) ORDER BY id FOR UPDATE`;
    const beforeTask = await projectTaskAccess(tx, actor, input.predecessorId, false);
    const afterTask = await projectTaskAccess(tx, actor, input.successorId, true);
    if (beforeTask?.projectId !== projectId || afterTask?.projectId !== projectId) return timelineForbidden;
    if (await tx.task.findFirst({ where: { parentTaskId: { in: [input.predecessorId, input.successorId] } }, select: { id: true } })) {
      return { ...invalid, message: "Việc có bước không nối phụ thuộc được" };
    }
    const existing = input.id ? await tx.taskDependency.findUnique({ where: { id: input.id } }) : null;
    if (input.id && (!existing || existing.predecessorId !== input.predecessorId || existing.successorId !== input.successorId)) return timelineForbidden;
    if (existing && existing.version !== input.expectedVersion) return stale;
    const graph = await readGraph(tx, actor, projectId, true);
    if (!graph) return tooLarge;
    const pair = { predecessorId: input.predecessorId, successorId: input.successorId, type: input.type };
    const otherEdges = graph.edges.filter((edge) => edge.id !== input.id);
    if (otherEdges.some((edge) => edge.predecessorId === pair.predecessorId && edge.successorId === pair.successorId && edge.type === pair.type)) return invalid;
    const verdict = checkDependencyGraph(graph.plans.map((plan) => plan.taskId), [...otherEdges, pair]);
    if (verdict === "CYCLE") return { ok: false, code: "CYCLE", message: "Phụ thuộc tạo vòng lặp" };
    if (verdict !== "OK") return verdict === "LIMIT" ? tooLarge : invalid;
    const effectiveDay = beforeTask.plannedStartOn ? day(beforeTask.plannedStartOn) : todayVN();
    const calendar = await resolveCalendar(tx, projectId, effectiveDay);
    if (!calendar) return missingCalendar;
    const saved = existing ? await tx.taskDependency.update({
      where: { id: existing.id, version: existing.version },
      data: { type: input.type, lagWorkingDays: input.lagWorkingDays, calendarVersionId: calendar.versionId, version: { increment: 1 } },
    }) : await tx.taskDependency.create({ data: { ...pair, lagWorkingDays: input.lagWorkingDays, calendarVersionId: calendar.versionId } });
    await timelineAudit(tx, actor, projectId, "DEPENDENCY_SAVED", existing ? dependencyDTO(existing) : null, dependencyDTO(saved), input.successorId);
    return { ok: true, data: dependencyDTO(saved) };
  });
}

export async function deleteDependencyStageA(db: PrismaClient, actor: TimelineActor, id: string, expectedVersion: number): Promise<ActionResult<null>> {
  if (workloadPlanningEnabled()) return { ok: false, code: "PLAN_APPROVAL_REQUIRED", message: "Thay đổi phụ thuộc qua đề xuất kế hoạch." };
  if (!validVersion(expectedVersion)) return invalid;
  return db.$transaction(async (tx) => {
    const edge = await tx.taskDependency.findUnique({ where: { id } });
    if (!edge) return timelineForbidden;
    const afterTask = await projectTaskAccess(tx, actor, edge.successorId, true);
    if (!afterTask?.projectId || !await projectTimelineAccess(tx, actor, afterTask.projectId, true)) return timelineForbidden;
    await tx.$queryRaw`SELECT id FROM "Task" WHERE id IN (${edge.predecessorId}, ${edge.successorId}) ORDER BY id FOR UPDATE`;
    const fresh = await tx.taskDependency.findUnique({ where: { id } });
    if (!fresh || fresh.version !== expectedVersion) return stale;
    const currentAfter = await projectTaskAccess(tx, actor, edge.successorId, true);
    const beforeTask = await projectTaskAccess(tx, actor, edge.predecessorId, false);
    if (currentAfter?.projectId !== afterTask.projectId || beforeTask?.projectId !== afterTask.projectId) return timelineForbidden;
    const removed = await tx.taskDependency.deleteMany({ where: { id, version: expectedVersion } });
    if (!removed.count) return stale;
    await timelineAudit(tx, actor, afterTask.projectId, "DEPENDENCY_DELETED", dependencyDTO(fresh), null, edge.successorId);
    return { ok: true, data: null };
  });
}

export async function saveMilestoneStageA(db: PrismaClient, actor: TimelineActor, input: MilestoneInput): Promise<ActionResult<MilestoneDTO>> {
  const title = typeof input.title === "string" ? input.title.trim() : "";
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (!title || title.length > 200 || !isISODate(input.onDate) || reason.length > 500 ||
      typeof input.isFixed !== "boolean" || typeof input.isEventDay !== "boolean" ||
      (input.id && !validVersion(input.expectedVersion))) return invalid;
  return db.$transaction(async (tx) => {
    if (!await projectTimelineAccess(tx, actor, input.projectId, true)) return timelineForbidden;
    const current = input.id ? await tx.projectMilestone.findFirst({ where: { id: input.id, projectId: input.projectId } }) : null;
    if (input.id && !current) return timelineForbidden;
    if (current && current.version !== input.expectedVersion) return stale;
    if (current?.isFixed && (day(current.onDate) !== input.onDate || !input.isFixed) && !reason) {
      return { ...invalid, message: "Cần lý do khi thay đổi mốc cố định" };
    }
    const data = { title, onDate: new Date(input.onDate), isFixed: input.isFixed, isEventDay: input.isEventDay };
    const saved = current
      ? await tx.projectMilestone.update({ where: { id: current.id, version: current.version }, data: { ...data, version: { increment: 1 } } })
      : await tx.projectMilestone.create({ data: { ...data, projectId: input.projectId } });
    const dto = milestoneDTO(saved);
    await timelineAudit(tx, actor, input.projectId, "MILESTONE_SAVED", current ? milestoneDTO(current) : null, { ...dto, reason: reason || null });
    return { ok: true, data: dto };
  });
}

export async function saveGroupStageA(db: PrismaClient, actor: TimelineActor, input: GroupInput): Promise<ActionResult<TaskTimelineGroup>> {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name || name.length > 120 || !["PHASE", "SCOPE"].includes(input.kind) || (input.id && !validVersion(input.expectedVersion))) return invalid;
  return db.$transaction(async (tx) => {
    if (!await projectTimelineAccess(tx, actor, input.projectId, "GROUPS")) return timelineForbidden;
    const groups = await tx.taskTimelineGroup.findMany({ where: { projectId: input.projectId }, take: MAX_TIMELINE_TASKS + 1 });
    if (groups.length > MAX_TIMELINE_TASKS || (!input.id && groups.length === MAX_TIMELINE_TASKS)) return tooLarge;
    const byId = new Map(groups.map((group) => [group.id, group]));
    const current = input.id ? byId.get(input.id) : undefined;
    if (input.id && !current) return timelineForbidden;
    if (current && current.version !== input.expectedVersion) return stale;
    const visited = new Set<string>();
    for (let id = input.parentId; id !== null;) {
      if (id === input.id || visited.has(id)) return { ok: false, code: "CYCLE", message: "Nhóm tạo vòng lặp" };
      const parent = byId.get(id);
      if (!parent) return invalid;
      visited.add(id);
      id = parent.parentId;
    }
    const data = { name, parentId: input.parentId, kind: input.kind };
    const saved = current ? await tx.taskTimelineGroup.update({
      where: { id: current.id, version: current.version }, data: { ...data, version: { increment: 1 } },
    }) : await tx.taskTimelineGroup.create({
      data: { ...data, projectId: input.projectId, sortOrder: Math.max(0, ...groups.map((g) => g.sortOrder)) + 1 },
    });
    await timelineAudit(tx, actor, input.projectId, "GROUP_SAVED", current ?? null, saved);
    return { ok: true, data: saved };
  });
}

export async function deleteStructureStageA(
  db: PrismaClient, actor: TimelineActor, kind: "GROUP" | "MILESTONE", input: { id: string; expectedVersion: number; reason?: string },
): Promise<ActionResult<null>> {
  if (!validVersion(input.expectedVersion)) return invalid;
  return db.$transaction(async (tx) => {
    const load = () => kind === "GROUP"
      ? tx.taskTimelineGroup.findUnique({ where: { id: input.id } })
      : tx.projectMilestone.findUnique({ where: { id: input.id } });
    const original = await load();
    if (!original || !await projectTimelineAccess(tx, actor, original.projectId, true)) return timelineForbidden;
    const current = await load();
    if (!current || current.version !== input.expectedVersion || current.projectId !== original.projectId) return stale;
    const where = { id: current.id, version: current.version };
    if (kind === "GROUP") {
      const children = await tx.taskTimelineGroup.count({ where: { parentId: current.id } });
      if (children) return { ...invalid, message: "Di chuyển các nhóm con trước khi xoá nhóm" };
      await tx.task.updateMany({
        where: { projectId: current.projectId, timelineGroupId: current.id },
        data: { timelineGroupId: null, planningVersion: { increment: 1 } },
      });
      await tx.taskTimelineGroup.delete({ where });
      await timelineAudit(tx, actor, current.projectId, "GROUP_DELETED", current as TaskTimelineGroup, null);
    } else {
      const milestone = current as ProjectMilestone;
      const reason = typeof input.reason === "string" ? input.reason.trim() : "";
      if (reason.length > 500 || (milestone.isFixed && !reason)) return { ...invalid, message: "Cần lý do khi xoá mốc cố định" };
      await tx.$queryRaw`SELECT id FROM "ProjectMilestone" WHERE id = ${current.id} FOR UPDATE`;
      const constraints = await tx.milestoneTaskConstraint.count({ where: { milestoneId: current.id } });
      if (constraints) return { ...invalid, message: "Gỡ các ràng buộc công việc trước khi xoá mốc" };
      await tx.projectMilestone.delete({ where });
      await timelineAudit(tx, actor, current.projectId, "MILESTONE_DELETED", { ...milestoneDTO(milestone), reason }, null);
    }
    return { ok: true, data: null };
  });
}

export async function publishCalendarStageA(db: PrismaClient, actor: TimelineActor, input: CalendarInput): Promise<ActionResult<WorkCalendarDTO>> {
  const normalized = normalizeCalendar(input);
  if (!normalized) return invalid;
  return db.$transaction(async (tx) => {
    const user = await projectTimelineAccess(tx, actor, input.projectId, true);
    if (user?.role !== "ADMIN") return timelineForbidden;
    const latest = await tx.workCalendarVersion.findFirst({ where: { projectId: input.projectId }, orderBy: { version: "desc" } });
    const stored = await tx.workCalendarVersion.create({
      data: { projectId: input.projectId, effectiveFrom: new Date(input.effectiveFrom), version: (latest?.version ?? 0) + 1, ...normalized },
    });
    const dto = toWorkCalendar(stored)!;
    await timelineAudit(tx, actor, input.projectId, "CALENDAR_PUBLISHED", null, dto);
    return { ok: true, data: dto };
  });
}
