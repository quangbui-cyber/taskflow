import type { WorkloadWriteDb } from "./programMutation";
import { createHash } from "node:crypto";
import { Prisma, type WorkCalendarVersion } from "@prisma/client";
import { MAX_TIMELINE_EDGES, MAX_TIMELINE_TASKS, checkDependencyGraph } from "./dependencies";
import type {
  ActionResult, ApplyTemplateInput, ISODate, SaveTemplateInput, TemplateDraftDTO, TimelineTemplateSummaryDTO,
} from "./stageAContract";
import { EVENT_TEMPLATE_KIND_LABELS } from "./stageAContract";
import { currentTimelineActor, projectTimelineAccess, type TimelineActor, type TimelineTx } from "./timelineAccess";
import { addDays, diffDays, isISODate, isWorkingDay, isoToDateVN, pickEventDate, todayVN } from "./timelineDates";
import { timelineAudit, timelineForbidden } from "./timelineService";
import { recordNewTaskRevisionsTx } from "./revisionBootstrap";
import { toWorkCalendar } from "./workCalendar";

function templateTransaction<T>(
  db: WorkloadWriteDb, run: (tx: TimelineTx) => Promise<T>,
  options?: { isolationLevel?: Prisma.TransactionIsolationLevel; timeout?: number },
) {
  return "$transaction" in db ? db.$transaction(run, options) : run(db);
}
const invalid = { ok: false, code: "INVALID", message: "Thông tin template hoặc ngày sự kiện không hợp lệ" } as const;
const stale = { ok: false, code: "STALE", message: "Template hoặc lịch đã thay đổi. Hãy xem trước lại" } as const;
const missing = { ok: false, code: "NOT_FOUND", message: "Không tìm thấy template" } as const;
const unavailable = { ok: false, code: "UNAVAILABLE", message: "Chưa xác định được lịch làm việc cho template" } as const;
const versionRequired = (value?: number): value is number => typeof value === "number" && Number.isInteger(value) && value >= 1 && value < 2_147_483_647;
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const cleanName = (name: string) => name.trim().toLocaleLowerCase("vi");

const templateInclude = {
  owner: { select: { name: true } },
  tasks: { orderBy: [{ sortOrder: "asc" }, { key: "asc" }], take: MAX_TIMELINE_TASKS + 1 },
  groups: { orderBy: [{ sortOrder: "asc" }, { key: "asc" }], take: MAX_TIMELINE_TASKS + 1 },
  milestones: { orderBy: { key: "asc" }, take: MAX_TIMELINE_TASKS + 1 },
  dependencies: { orderBy: [{ predecessorKey: "asc" }, { successorKey: "asc" }, { type: "asc" }], take: MAX_TIMELINE_EDGES + 1 },
} satisfies Prisma.TimelineTemplateInclude;

type Template = Prisma.TimelineTemplateGetPayload<{ include: typeof templateInclude }>;
type ActorRow = { id: string; role: string };
type CalendarRow = WorkCalendarVersion;
type TargetGroup = { id: string; name: string; parentId: string | null; kind: "PHASE" | "SCOPE" };

function summary(template: Pick<Template, "id" | "name" | "kind" | "ownerId" | "owner" | "shared" | "tasks" | "version">, user: ActorRow): TimelineTemplateSummaryDTO {
  const isMine = template.ownerId === user.id;
  return {
    id: template.id, name: template.name, kind: template.kind, ownerName: template.owner.name,
    isMine, shared: template.shared, taskCount: template.tasks.length, version: template.version,
    canEdit: isMine || user.role === "ADMIN", span: template.tasks.length
      ? [Math.min(...template.tasks.map((task) => task.startOffset)), Math.max(...template.tasks.map((task) => task.endOffset))] : null,
  };
}

function visible(user: ActorRow): Prisma.TimelineTemplateWhereInput {
  return { OR: [{ ownerId: user.id }, { shared: true }] };
}

async function calendarsFor(tx: TimelineTx, projectId: string) {
  return tx.workCalendarVersion.findMany({
    where: { projectId }, orderBy: [{ effectiveFrom: "desc" }, { version: "desc" }], take: MAX_TIMELINE_TASKS + 1,
  });
}

function effectiveCalendars(rows: CalendarRow[]) {
  return rows.map((row) => ({ effectiveFrom: row.effectiveFrom.toISOString().slice(0, 10), calendar: toWorkCalendar(row) }));
}

function draftDate(eventDate: ISODate, offset: number, calendars: ReturnType<typeof effectiveCalendars>) {
  if (!Number.isInteger(offset) || Math.abs(offset) > 3_660) return null;
  const raw = addDays(eventDate, offset);
  if (!isISODate(raw)) return null;
  if (!offset) return { date: raw, shifted: false };
  let date = raw;
  for (let attempt = 0; attempt < 3_660; attempt++) {
    const effective = calendars.find((calendar) => calendar.effectiveFrom <= date)?.calendar;
    if (!effective) return null;
    if (isWorkingDay(effective, date)) return { date, shifted: date !== raw };
    date = addDays(date, -1);
    if (!isISODate(date)) return null;
  }
  return null;
}

function groupOrder<T extends { key: string; parentKey: string | null }>(groups: readonly T[]) {
  const byParent = new Map<string | null, T[]>();
  for (const group of groups) {
    const siblings = byParent.get(group.parentKey);
    if (siblings) siblings.push(group);
    else byParent.set(group.parentKey, [group]);
  }
  const ordered = [...(byParent.get(null) ?? [])];
  for (let i = 0; i < ordered.length; i++) {
    const children = byParent.get(ordered[i].key);
    if (children) ordered.push(...children);
  }
  return ordered.length === groups.length ? ordered : null;
}

function groupReuse(groups: TemplateDraftDTO["groups"], target: TargetGroup[]) {
  const ids = new Map<string, string>();
  const names: string[] = [];
  for (const group of groups) {
    const parentId = group.parentKey ? ids.get(group.parentKey) : null;
    if (group.parentKey && !parentId) continue;
    const kind = parentId ? "SCOPE" : "PHASE";
    const reused = target.find((row) => row.parentId === parentId && row.kind === kind && cleanName(row.name) === cleanName(group.name));
    if (reused) {
      ids.set(group.key, reused.id);
      names.push(group.name);
    }
  }
  return { ids, names };
}

function buildDraft(template: Template, targetGroups: TargetGroup[], rows: CalendarRow[], date: ISODate): ActionResult<TemplateDraftDTO> {
  if (!isISODate(date) || template.tasks.length > MAX_TIMELINE_TASKS || template.groups.length > MAX_TIMELINE_TASKS ||
      template.milestones.length > MAX_TIMELINE_TASKS || template.dependencies.length > MAX_TIMELINE_EDGES ||
      rows.length > MAX_TIMELINE_TASKS || targetGroups.length > MAX_TIMELINE_TASKS) return invalid;
  const orderedGroups = groupOrder(template.groups);
  if (!orderedGroups || checkDependencyGraph(template.tasks.map((task) => task.key), template.dependencies.map((edge) => ({
    predecessorId: edge.predecessorKey, successorId: edge.successorKey,
  }))) !== "OK") return invalid;
  const groups = orderedGroups.map(({ key, name, parentKey }) => ({ key, name, parentKey }));
  const calendars = effectiveCalendars(rows);
  const tasks: TemplateDraftDTO["tasks"] = [];
  const milestones: TemplateDraftDTO["milestones"] = [];
  const today = todayVN();
  for (const { key, title, groupKey, startOffset, endOffset } of template.tasks) {
    const start = draftDate(date, startOffset, calendars);
    const end = draftDate(date, endOffset, calendars);
    if (!start || !end) return unavailable;
    if (end.date < start.date) return invalid;
    tasks.push({
      key, title, groupKey, startOffset, endOffset, plannedStartOn: start.date, plannedEndOn: end.date,
      shifted: start.shifted || end.shifted, inPast: end.date < today,
    });
  }
  for (const { key, title, offset, isFixed, isEventDay } of template.milestones) {
    const mark = draftDate(date, offset, calendars);
    if (!mark) return unavailable;
    milestones.push({ key, title, offset, isFixed, isEventDay, onDate: mark.date });
  }
  return { ok: true, data: {
    templateId: template.id, templateVersion: template.version, calendarFingerprint: hash(rows),
    eventDate: date, groups, tasks, milestones, dependencyCount: template.dependencies.length,
    reusedGroupNames: groupReuse(groups, targetGroups).names,
  } };
}

export async function listTimelineTemplates(db: WorkloadWriteDb, actor: TimelineActor): Promise<ActionResult<TimelineTemplateSummaryDTO[]>> {
  return templateTransaction(db, async (tx) => {
    const user = await currentTimelineActor(tx, actor);
    if (!user) return timelineForbidden;
    const templates = await tx.timelineTemplate.findMany({
      where: visible(user), include: templateInclude, orderBy: [{ name: "asc" }, { id: "asc" }],
    });
    return { ok: true, data: templates.map((template) => summary(template, user)) };
  });
}

const targetGroupsFor = (tx: TimelineTx, projectId: string) => tx.taskTimelineGroup.findMany({
  where: { projectId }, orderBy: [{ sortOrder: "asc" }, { id: "asc" }], take: MAX_TIMELINE_TASKS + 1,
});

export async function previewTimelineTemplate(
  db: WorkloadWriteDb, actor: TimelineActor, input: { projectId: string; templateId: string; eventDate: ISODate },
): Promise<ActionResult<TemplateDraftDTO>> {
  return templateTransaction(db, async (tx) => {
    const user = await projectTimelineAccess(tx, actor, input.projectId);
    if (!user) return timelineForbidden;
    const template = await tx.timelineTemplate.findFirst({ where: { id: input.templateId, ...visible(user) }, include: templateInclude });
    if (!template) return missing;
    return buildDraft(template, await targetGroupsFor(tx, input.projectId), await calendarsFor(tx, input.projectId), input.eventDate);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}

async function lockTemplate(tx: TimelineTx, id: string) {
  await tx.$queryRaw`SELECT id FROM "TimelineTemplate" WHERE id = ${id} FOR UPDATE`;
}

function selectionGroups(draft: TemplateDraftDTO, taskKeys: Set<string>) {
  const byKey = new Map(draft.groups.map((group) => [group.key, group]));
  const needed = new Set<string>();
  for (const task of draft.tasks) {
    if (!taskKeys.has(task.key)) continue;
    for (let key = task.groupKey; key && !needed.has(key); key = byKey.get(key)?.parentKey ?? null) needed.add(key);
  }
  return draft.groups.filter((group) => needed.has(group.key));
}

export async function applyTimelineTemplate(
  db: WorkloadWriteDb, actor: TimelineActor, input: ApplyTemplateInput,
): Promise<ActionResult<{ createdTaskIds: string[] }>> {
  if (!isISODate(input.eventDate) || !versionRequired(input.templateVersion) ||
      typeof input.requestId !== "string" || !/^[A-Za-z0-9_-]{12,128}$/.test(input.requestId) ||
      typeof input.calendarFingerprint !== "string" || !/^[a-f0-9]{64}$/.test(input.calendarFingerprint) ||
      !Array.isArray(input.taskKeys) || !input.taskKeys.length || input.taskKeys.length > MAX_TIMELINE_TASKS ||
      input.taskKeys.some((key) => typeof key !== "string" || !key || key.length > 128)) return invalid;
  const taskKeys = new Set(input.taskKeys);
  if (taskKeys.size !== input.taskKeys.length) return invalid;
  const payload = hash([input.templateId, input.templateVersion, input.eventDate, input.calendarFingerprint, [...taskKeys].sort()]);
  const receiptKey = "template:" + hash([actor.id, input.projectId, input.requestId]);
  return templateTransaction(db, async (tx) => {
    const user = await projectTimelineAccess(tx, actor, input.projectId, true);
    if (!user) return timelineForbidden;
    const receipt = await tx.timelineAudit.findUnique({ where: { idempotencyKey: receiptKey }, select: { after: true } });
    if (receipt) {
      const prior = receipt.after as { payload: string; createdTaskIds: string[] };
      return prior.payload === payload ? { ok: true, data: { createdTaskIds: prior.createdTaskIds } } : invalid;
    }
    await lockTemplate(tx, input.templateId);
    const template = await tx.timelineTemplate.findFirst({ where: { id: input.templateId, ...visible(user) }, include: templateInclude });
    if (!template) return missing;
    if (template.version !== input.templateVersion) return stale;
    const rows = await calendarsFor(tx, input.projectId);
    if (hash(rows) !== input.calendarFingerprint) return stale;
    const targetGroups = await targetGroupsFor(tx, input.projectId);
    const result = buildDraft(template, targetGroups, rows, input.eventDate);
    if (!result.ok) return result;
    const draft = result.data;
    const selected = draft.tasks.filter((task) => taskKeys.has(task.key));
    if (selected.length !== taskKeys.size) return invalid;
    const edges = template.dependencies.filter((edge) => taskKeys.has(edge.predecessorKey) && taskKeys.has(edge.successorKey));
    const [existingTasks, existingEdges, existingMilestones] = await Promise.all([
      tx.task.count({ where: { projectId: input.projectId } }),
      tx.taskDependency.count({ where: { predecessor: { projectId: input.projectId }, successor: { projectId: input.projectId } } }),
      tx.projectMilestone.findMany({ where: { projectId: input.projectId }, take: MAX_TIMELINE_TASKS + 1 }),
    ]);
    if (existingTasks + selected.length > MAX_TIMELINE_TASKS || existingEdges + edges.length > MAX_TIMELINE_EDGES ||
        existingMilestones.length + draft.milestones.length + 1 > MAX_TIMELINE_TASKS) return invalid;
    const calendars = effectiveCalendars(rows);
    const byKey = new Map(selected.map((task) => [task.key, task]));
    const edgeCalendars = edges.map((edge) => {
      const start = byKey.get(edge.predecessorKey)!.plannedStartOn;
      return calendars.find((calendar) => calendar.effectiveFrom <= start)?.calendar?.versionId;
    });
    if (edgeCalendars.some((id) => !id)) return unavailable;
    const selectedGroups = selectionGroups(draft, taskKeys);
    const { ids: groupIds } = groupReuse(selectedGroups, targetGroups);
    if (targetGroups.length + selectedGroups.length - groupIds.size > MAX_TIMELINE_TASKS) return invalid;
    let order = Math.max(0, ...targetGroups.map((row) => row.sortOrder));
    for (const group of selectedGroups) {
      if (groupIds.has(group.key)) continue;
      const parentId = group.parentKey ? groupIds.get(group.parentKey)! : null;
      const stored = await tx.taskTimelineGroup.create({ data: {
        projectId: input.projectId, parentId, name: group.name, kind: parentId ? "SCOPE" : "PHASE", sortOrder: ++order,
      } });
      groupIds.set(group.key, stored.id);
    }
    const largest = await tx.task.aggregate({ where: { projectId: input.projectId }, _max: { order: true } });
    let taskOrder = largest._max.order ?? 0;
    const taskIds = new Map<string, string>();
    const createdTasks = [];
    for (const task of selected) {
      const stored = await tx.task.create({ data: {
        title: task.title, creatorId: actor.id, projectId: input.projectId, order: ++taskOrder,
        plannedStartOn: new Date(task.plannedStartOn), plannedEndOn: new Date(task.plannedEndOn),
        timelineGroupId: task.groupKey ? groupIds.get(task.groupKey) : null, planningVersion: 1,
      } });
      taskIds.set(task.key, stored.id);
      createdTasks.push(stored);
    }
    await recordNewTaskRevisionsTx(tx, createdTasks);

    const milestones = [...draft.milestones];
    if (!milestones.some((milestone) => milestone.isEventDay && milestone.onDate === input.eventDate)) {
      milestones.push({ key: "", title: "Ngày sự kiện", offset: 0, onDate: input.eventDate, isFixed: true, isEventDay: true });
    }
    const seenMilestones = existingMilestones.map((milestone) => ({ ...milestone, onDate: milestone.onDate.toISOString().slice(0, 10) }));
    for (const milestone of milestones) {
      const duplicate = seenMilestones.some((row) => row.onDate === milestone.onDate &&
        ((milestone.isEventDay && row.isEventDay) || cleanName(row.title) === cleanName(milestone.title)));
      if (duplicate) continue;
      const stored = await tx.projectMilestone.create({ data: {
        projectId: input.projectId, title: milestone.title, onDate: new Date(milestone.onDate), isEventDay: milestone.isEventDay,
        isFixed: milestone.isFixed || (milestone.isEventDay && milestone.onDate === input.eventDate),
      } });
      seenMilestones.push({ ...stored, onDate: milestone.onDate });
    }
    if (edges.length) await tx.taskDependency.createMany({ data: edges.map((edge, index) => ({
      predecessorId: taskIds.get(edge.predecessorKey)!, successorId: taskIds.get(edge.successorKey)!,
      calendarVersionId: edgeCalendars[index]!, type: edge.type, lagWorkingDays: edge.lagWorkingDays,
    })) });
    const createdTaskIds = [...taskIds.values()];
    await tx.timelineAudit.create({ data: {
      actorId: actor.id, projectId: input.projectId, kind: "TEMPLATE_APPLIED", idempotencyKey: receiptKey,
      after: { templateId: template.id, templateVersion: template.version, eventDate: input.eventDate, payload, createdTaskIds },
    } });
    return { ok: true, data: { createdTaskIds } };
  }, { timeout: 30_000 });
}

export async function saveTimelineTemplate(db: WorkloadWriteDb, actor: TimelineActor, input: SaveTemplateInput): Promise<ActionResult<TimelineTemplateSummaryDTO>> {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name || name.length > 160 || !Object.hasOwn(EVENT_TEMPLATE_KIND_LABELS, input.kind) ||
      (input.shared !== undefined && typeof input.shared !== "boolean") || (input.id && !versionRequired(input.expectedVersion))) return invalid;
  return templateTransaction(db, async (tx) => {
    const user = await currentTimelineActor(tx, actor);
    if (!user) return timelineForbidden;
    if (input.id) {
      await lockTemplate(tx, input.id);
      const old = await tx.timelineTemplate.findUnique({ where: { id: input.id }, include: templateInclude });
      if (!old || (old.ownerId !== actor.id && user.role !== "ADMIN")) return timelineForbidden;
      if (old.version !== input.expectedVersion) return stale;
      const updated = await tx.timelineTemplate.update({
        where: { id: old.id, version: old.version },
        data: { name, kind: input.kind, shared: input.shared ?? old.shared, version: { increment: 1 } },
        include: templateInclude,
      });
      const dto = summary(updated, user);
      return { ok: true, data: dto };
    }

    const projectId = input.projectId;
    if (!projectId || !await projectTimelineAccess(tx, actor, projectId)) return timelineForbidden;
    const [project, tasks, groups, milestones, dependencies] = await Promise.all([
      tx.project.findUnique({ where: { id: projectId }, select: { executionStartAt: true } }),
      tx.task.findMany({
        where: { projectId, parentTaskId: null, plannedStartOn: { not: null }, plannedEndOn: { not: null } },
        orderBy: [{ order: "asc" }, { id: "asc" }], take: MAX_TIMELINE_TASKS + 1,
      }),
      targetGroupsFor(tx, projectId),
      tx.projectMilestone.findMany({ where: { projectId }, orderBy: { onDate: "asc" }, take: MAX_TIMELINE_TASKS + 1 }),
      tx.taskDependency.findMany({ where: { predecessor: { projectId }, successor: { projectId } }, take: MAX_TIMELINE_EDGES + 1 }),
    ]);
    if (tasks.length > MAX_TIMELINE_TASKS || !tasks.length || groups.length > MAX_TIMELINE_TASKS ||
        milestones.length > MAX_TIMELINE_TASKS || dependencies.length > MAX_TIMELINE_EDGES) return invalid;
    const eventDay = pickEventDate(todayVN(), milestones.filter((milestone) => milestone.isEventDay).map((item) => item.onDate.toISOString().slice(0, 10)))
      ?? (project?.executionStartAt ? isoToDateVN(project.executionStartAt.toISOString()) : null);
    if (!eventDay) return invalid;
    const groupById = new Map(groups.map((group) => [group.id, group]));
    const included = new Set<string>();
    for (const task of tasks) {
      for (let id = task.timelineGroupId; id && groupById.has(id) && !included.has(id); id = groupById.get(id)?.parentId ?? null) included.add(id);
    }
    const template = await tx.timelineTemplate.create({ data: { ownerId: actor.id, name, kind: input.kind, shared: input.shared ?? false } });
    const copiedGroups = groups.filter((group) => included.has(group.id));
    if (copiedGroups.length) await tx.templateGroup.createMany({ data: copiedGroups.map((group) => ({
      templateId: template.id, key: group.id, name: group.name, sortOrder: group.sortOrder, parentKey: group.parentId,
    })) });
    await tx.templateTask.createMany({ data: tasks.map((task, index) => ({
      templateId: template.id, key: task.id, title: task.title, groupKey: task.timelineGroupId && included.has(task.timelineGroupId) ? task.timelineGroupId : null,
      sortOrder: index, startOffset: diffDays(eventDay, task.plannedStartOn!.toISOString().slice(0, 10)),
      endOffset: diffDays(eventDay, task.plannedEndOn!.toISOString().slice(0, 10)),
    })) });
    if (milestones.length) await tx.templateMilestone.createMany({ data: milestones.map((milestone) => ({
      templateId: template.id, key: milestone.id, title: milestone.title, isFixed: milestone.isFixed,
      isEventDay: milestone.isEventDay, offset: diffDays(eventDay, milestone.onDate.toISOString().slice(0, 10)),
    })) });
    const copiedTaskIds = new Set(tasks.map((task) => task.id));
    const copiedDependencies = dependencies.filter((edge) => copiedTaskIds.has(edge.predecessorId) && copiedTaskIds.has(edge.successorId));
    if (copiedDependencies.length) await tx.templateDependency.createMany({ data: copiedDependencies.map((edge) => ({
      templateId: template.id, predecessorKey: edge.predecessorId, successorKey: edge.successorId, type: edge.type, lagWorkingDays: edge.lagWorkingDays,
    })) });
    const stored = await tx.timelineTemplate.findUniqueOrThrow({ where: { id: template.id }, include: templateInclude });
    const dto = summary(stored, user);
    await timelineAudit(tx, actor, projectId, "TEMPLATE_SAVED", null, dto);
    return { ok: true, data: dto };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30_000 });
}

export async function deleteTimelineTemplate(
  db: WorkloadWriteDb, actor: TimelineActor, input: { id: string; expectedVersion: number },
): Promise<ActionResult<null>> {
  if (!versionRequired(input.expectedVersion)) return invalid;
  return templateTransaction(db, async (tx) => {
    const user = await currentTimelineActor(tx, actor);
    if (!user) return timelineForbidden;
    await lockTemplate(tx, input.id);
    const old = await tx.timelineTemplate.findUnique({ where: { id: input.id } });
    if (!old || (old.ownerId !== actor.id && user.role !== "ADMIN")) return timelineForbidden;
    const deleted = await tx.timelineTemplate.deleteMany({ where: { id: old.id, version: input.expectedVersion } });
    return deleted.count ? { ok: true, data: null } : stale;
  });
}
