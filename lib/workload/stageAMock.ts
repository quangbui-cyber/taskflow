import "server-only";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { CLOSED_TASK_STATUSES } from "@/lib/types";
import type {
  ActionResult,
  CalendarInput,
  ChecklistItemDTO,
  CompanyScheduleDTO,
  DependencyDTO,
  DependencyInput,
  GroupInput,
  ISODate,
  MilestoneConstraintDTO,
  MilestoneDTO,
  MilestoneInput,
  PlanPatch,
  PlanPreviewDTO,
  PortfolioFilters,
  PortfolioOverviewDTO,
  PortfolioProgramDTO,
  ProjectTimelineDTO,
  TaskPlanDTO,
  TaskStepSummaryDTO,
  TaskStepsDTO,
  TaskTemplateStepDTO,
  TaskTemplateSummaryDTO,
  TemplateDraftDTO,
  TemplateTaskDTO,
  TimelineGroupDTO,
  TimelineTemplateDTO,
  TimelineTemplateSummaryDTO,
  WorkCalendarDTO,
  WorkloadStageAApi,
} from "./stageAContract";
import { addDays, diffDays, eachDay, isISODate, isoToDateVN, pickEventDate, rangeOverlaps, templateDate, todayVN } from "./timelineDates";
import { createsCycle, evaluateTimeline } from "./timelineRules";

/**
 * MOCK chỉ để duyệt UI Stage A (W-54). Đọc Project/Task/Member thật ở chế độ chỉ đọc;
 * lịch kế hoạch, nhóm, mốc, phụ thuộc và lịch làm việc giữ trong bộ nhớ tiến trình dev,
 * mất khi khởi động lại. Không ghi DB, không kiểm quyền thật, không phải bằng chứng backend.
 */

type ProjectStore = {
  groups: TimelineGroupDTO[];
  milestones: MilestoneDTO[];
  constraints: MilestoneConstraintDTO[];
  dependencies: DependencyDTO[];
  calendar: WorkCalendarDTO | null;
};

type Store = {
  projects: Map<string, ProjectStore>;
  plans: Map<string, { plannedStartOn: ISODate | null; plannedEndOn: ISODate | null; groupId: string | null; planningVersion: number }>;
  seq: number;
  startedAt: number;
};

const globalStore = globalThis as unknown as { __workloadStageAMock?: Store };
const store: Store = (globalStore.__workloadStageAMock ??= { projects: new Map(), plans: new Map(), seq: 1, startedAt: Date.now() });

function nextId(prefix: string) {
  return `${prefix}_mock_${store.seq++}`;
}

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return Math.abs(h);
}

const closed = new Set<string>(CLOSED_TASK_STATUSES);

type TaskRow = {
  id: string;
  title: string;
  status: string;
  dueDate: Date | null;
  assigneeId: string | null;
  projectId: string | null;
  order: number;
  createdAt: Date;
};

function ensureProject(projectId: string, executionStartAt: Date | null): ProjectStore {
  let project = store.projects.get(projectId);
  if (project) return project;
  const today = todayVN();
  const prep = { id: nextId("grp"), projectId, parentId: null, kind: "PHASE" as const, name: "Chuẩn bị", sortOrder: 1, version: 1 };
  const run = { id: nextId("grp"), projectId, parentId: null, kind: "PHASE" as const, name: "Triển khai", sortOrder: 2, version: 1 };
  const logistics = { id: nextId("grp"), projectId, parentId: run.id, kind: "SCOPE" as const, name: "Hậu cần", sortOrder: 3, version: 1 };
  const eventDay = executionStartAt ? isoToDateVN(executionStartAt.toISOString()) : addDays(today, 16);
  project = {
    groups: [prep, run, logistics],
    milestones: [
      { id: nextId("ms"), projectId, title: "Duyệt concept", onDate: addDays(today, 4), isFixed: false, isEventDay: false, version: 1 },
      { id: nextId("ms"), projectId, title: "Ngày sự kiện", onDate: eventDay, isFixed: true, isEventDay: true, version: 1 },
    ],
    constraints: [],
    dependencies: [],
    calendar: hash(projectId) % 5 === 0
      ? null
      : {
          versionId: nextId("cal"),
          effectiveFrom: addDays(today, -60),
          weekdays: [1, 2, 3, 4, 5],
          exceptions: [{ date: "2027-01-01", working: false, label: "Tết Dương lịch" }],
        },
  };
  store.projects.set(projectId, project);
  return project;
}

function seededPlan(task: TaskRow, groups: TimelineGroupDTO[] | null) {
  const h = hash(task.id);
  const today = todayVN();
  const groupId = groups && groups.length ? groups[h % groups.length].id : null;
  if (closed.has(task.status)) {
    const start = addDays(today, -10 - (h % 12));
    return { plannedStartOn: start, plannedEndOn: addDays(start, h % 4), groupId, planningVersion: 1 };
  }
  // Task tạo sau khi mock khởi động: vào Chưa lên kế hoạch như luồng tạo nhanh W-50.
  if (h % 4 === 0 || task.createdAt.getTime() > store.startedAt) return { plannedStartOn: null, plannedEndOn: null, groupId: null, planningVersion: 0 };
  const start = addDays(today, (h % 15) - 4);
  return { plannedStartOn: start, plannedEndOn: addDays(start, (h >> 3) % 5), groupId, planningVersion: 1 };
}

function planFor(task: TaskRow, groups: TimelineGroupDTO[] | null) {
  return store.plans.get(task.id) ?? seededPlan(task, groups);
}

function toPlanDTO(task: TaskRow, groups: TimelineGroupDTO[] | null, canEditPlan: boolean): TaskPlanDTO {
  const plan = planFor(task, groups);
  return {
    taskId: task.id,
    plannedStartOn: plan.plannedStartOn,
    plannedEndOn: plan.plannedEndOn,
    dueDate: task.dueDate?.toISOString() ?? null,
    planningVersion: plan.planningVersion,
    groupId: plan.groupId,
    canEditPlan,
  };
}

/** Lịch mẫu chia nhóm theo số nhóm; chốt lại trước khi đổi danh sách nhóm để việc cũ không bị xáo. */
async function freezeSeededPlans(projectId: string, groups: TimelineGroupDTO[]) {
  const rows = await prisma.task.findMany({ where: { projectId }, select: taskSelect });
  for (const row of rows) if (!store.plans.has(row.id)) store.plans.set(row.id, seededPlan(row, groups));
}

const taskSelect = { id: true, title: true, status: true, dueDate: true, assigneeId: true, projectId: true, order: true, createdAt: true } as const;

async function projectAccess(projectId: string) {
  const user = await requireUser();
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { id: true, executionStartAt: true, ownerId: true, members: { select: { userId: true } } },
  });
  if (!project) return null;
  const member = project.members.some((m) => m.userId === user.id);
  const canEdit = member || user.role === "ADMIN";
  return { user, project, canEdit, canEditStructure: canEdit, canEditCalendar: user.role === "ADMIN" || project.ownerId === user.id };
}

function seedDependencies(projectStore: ProjectStore, tasks: TaskRow[]) {
  if (projectStore.dependencies.length || projectStore.constraints.length) return;
  const planned = tasks
    .filter((task) => !closed.has(task.status))
    .map((task) => ({ task, plan: planFor(task, projectStore.groups) }))
    .filter(({ plan }) => plan.plannedStartOn)
    .sort((a, b) => a.plan.plannedStartOn!.localeCompare(b.plan.plannedStartOn!));
  for (let i = 0; i + 1 < Math.min(planned.length, 4); i++) {
    projectStore.dependencies.push({
      id: nextId("dep"),
      predecessorId: planned[i].task.id,
      successorId: planned[i + 1].task.id,
      type: i === 1 ? "SS" : "FS",
      lagWorkingDays: 0,
      version: 1,
    });
  }
  const fixed = projectStore.milestones.find((m) => m.isFixed);
  const last = planned[planned.length - 1];
  if (fixed && last) {
    projectStore.constraints.push({ id: nextId("mc"), milestoneId: fixed.id, taskId: last.task.id, boundary: "FINISH", relation: "ON_OR_BEFORE", version: 1 });
  }
}

async function countsFor(userIds: string[], from: ISODate, to: ISODate) {
  if (!userIds.length) return { counts: [], unplanned: [] };
  const tasks = await prisma.task.findMany({
    where: { assigneeId: { in: userIds }, status: { notIn: [...CLOSED_TASK_STATUSES] } },
    select: taskSelect,
  });
  const perDay = new Map<string, number>();
  const unplanned = new Map<string, number>();
  for (const task of tasks) {
    const groups = task.projectId ? store.projects.get(task.projectId)?.groups ?? null : null;
    const plan = planFor(task, groups);
    const userId = task.assigneeId!;
    if (!plan.plannedStartOn || !plan.plannedEndOn) {
      unplanned.set(userId, (unplanned.get(userId) ?? 0) + 1);
      continue;
    }
    if (!rangeOverlaps(plan.plannedStartOn, plan.plannedEndOn, from, to)) continue;
    const start = plan.plannedStartOn < from ? from : plan.plannedStartOn;
    const end = plan.plannedEndOn > to ? to : plan.plannedEndOn;
    for (const day of eachDay(start, end)) {
      const key = `${userId}|${day}`;
      perDay.set(key, (perDay.get(key) ?? 0) + 1);
    }
  }
  return {
    counts: [...perDay].map(([key, count]) => {
      const [userId, date] = key.split("|");
      return { userId, date, count };
    }),
    unplanned: [...unplanned].map(([userId, count]) => ({ userId, count })),
  };
}

async function buildTimeline(projectId: string, from: ISODate, to: ISODate): Promise<ActionResult<ProjectTimelineDTO>> {
  const access = await projectAccess(projectId);
  if (!access) return { ok: false, code: "NOT_FOUND", message: "Không tìm thấy dự án" };
  const projectStore = ensureProject(projectId, access.project.executionStartAt);
  const tasks = await prisma.task.findMany({ where: { projectId }, select: taskSelect, orderBy: { order: "asc" } });
  seedDependencies(projectStore, tasks);
  const plans = tasks.map((task) => toPlanDTO(task, projectStore.groups, access.canEdit));
  const counts = await countsFor(access.project.members.map((m) => m.userId), from, to);
  return {
    ok: true,
    data: {
      projectId,
      asOf: todayVN(),
      calendar: projectStore.calendar,
      groups: projectStore.groups,
      milestones: projectStore.milestones,
      milestoneConstraints: projectStore.constraints,
      plans,
      dependencies: projectStore.dependencies,
      conflicts: evaluateTimeline({ ...projectStore, milestoneConstraints: projectStore.constraints, plans, tasks }),
      openTaskCounts: counts.counts,
      unplannedOpenByUser: counts.unplanned,
      taskSteps: stepSummaries(tasks),
      canEditStructure: access.canEditStructure,
      canEditCalendar: access.canEditCalendar,
    },
  };
}

async function loadTaskForPatch(patch: PlanPatch) {
  const task = await prisma.task.findUnique({ where: { id: patch.taskId }, select: taskSelect });
  if (!task?.projectId) return { error: { ok: false as const, code: "NOT_FOUND" as const, message: "Không tìm thấy task" } };
  const access = await projectAccess(task.projectId);
  if (!access?.canEdit) return { error: { ok: false as const, code: "FORBIDDEN" as const, message: "Bạn không có quyền sửa lịch task này" } };
  const projectStore = ensureProject(task.projectId, access.project.executionStartAt);
  const current = planFor(task, projectStore.groups);
  if (current.planningVersion !== patch.expectedPlanningVersion) {
    return { error: { ok: false as const, code: "STALE" as const, message: "Lịch task vừa được người khác cập nhật, hãy tải lại" } };
  }
  const start = patch.plannedStartOn;
  const end = patch.plannedEndOn;
  if ((start === null) !== (end === null) || (start && (!isISODate(start) || !isISODate(end) || start > end!))) {
    return { error: { ok: false as const, code: "INVALID" as const, message: "Ngày bắt đầu phải trước hoặc bằng ngày kết thúc" } };
  }
  if (patch.groupId && !projectStore.groups.some((g) => g.id === patch.groupId)) {
    return { error: { ok: false as const, code: "INVALID" as const, message: "Nhóm không thuộc dự án" } };
  }
  return { task, access, projectStore, current };
}

async function previewOrSave(patch: PlanPatch, save: boolean): Promise<ActionResult<PlanPreviewDTO>> {
  const loaded = await loadTaskForPatch(patch);
  if ("error" in loaded) return loaded.error!;
  const { task, access, projectStore, current } = loaded;
  const next = {
    plannedStartOn: patch.plannedStartOn,
    plannedEndOn: patch.plannedEndOn,
    groupId: patch.groupId === undefined ? current.groupId : patch.groupId,
    planningVersion: current.planningVersion + (save ? 1 : 0),
  };
  const tasks = await prisma.task.findMany({ where: { projectId: task.projectId }, select: taskSelect });
  const plans = tasks.map((row) => (row.id === task.id ? { ...toPlanDTO(row, projectStore.groups, true), ...next } : toPlanDTO(row, projectStore.groups, true)));
  const conflicts = evaluateTimeline({ ...projectStore, milestoneConstraints: projectStore.constraints, plans, tasks });
  if (save) store.plans.set(task.id, next);
  return { ok: true, data: { plan: { ...toPlanDTO(task, projectStore.groups, access.canEdit), ...next }, conflicts } };
}

async function structureAccess(projectId: string) {
  const access = await projectAccess(projectId);
  if (!access) return null;
  return { access, projectStore: ensureProject(projectId, access.project.executionStartAt) };
}

function findProjectOf<T extends { id: string }>(pick: (p: ProjectStore) => T[], id: string) {
  for (const [projectId, projectStore] of store.projects) {
    const item = pick(projectStore).find((entry) => entry.id === id);
    if (item) return { projectId, projectStore, item };
  }
  return null;
}

async function taskProjectId(taskId: string) {
  return (await prisma.task.findUnique({ where: { id: taskId }, select: { projectId: true } }))?.projectId ?? null;
}

// ---------- Tổng quan / Lịch dự án ----------

async function loadPrograms(filters: PortfolioFilters) {
  const user = await requireUser();
  const asOf = filters.asOf ?? todayVN();
  const statuses = filters.status === "PENDING" ? ["PENDING"] : filters.status === "ALL" ? ["ON_PROCESS", "PENDING"] : ["ON_PROCESS"];
  if (filters.includeForecast) statuses.push("BIDDING");
  const projects = await prisma.project.findMany({
    where: {
      status: { in: statuses },
      ...(filters.q ? { name: { contains: filters.q, mode: "insensitive" as const } } : {}),
      ...(filters.team ? { OR: [{ responsibleTeamId: filters.team }, { account: { teamId: filters.team } }] } : {}),
    },
    select: {
      id: true,
      name: true,
      status: true,
      executionStartAt: true,
      executionEndAt: true,
      responsibleTeam: { select: { id: true, name: true } },
      account: { select: { team: { select: { id: true, name: true } } } },
      members: { select: { userId: true, user: { select: { id: true, name: true, avatarUrl: true, isActive: true } } } },
      tasks: { select: taskSelect },
    },
    orderBy: { executionStartAt: "asc" },
    take: 200,
  });
  const teams = await prisma.salesTeam.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } });
  const programs: PortfolioProgramDTO[] = projects.map((project) => {
    const projectStore = ensureProject(project.id, project.executionStartAt);
    const open = project.tasks.filter((task) => !closed.has(task.status));
    const plans = open.map((task) => toPlanDTO(task, projectStore.groups, false));
    const planned = plans.filter((plan) => plan.plannedStartOn && plan.plannedEndOn);
    const deadlineConflicts = planned.filter((plan) => plan.dueDate && plan.plannedEndOn! > isoToDateVN(plan.dueDate)).length;
    const unplanned = plans.length - planned.length;
    const missingAssignee = open.filter((task) => !task.assigneeId).length;
    const overdue = open.filter((task) => task.dueDate && isoToDateVN(task.dueDate.toISOString()) < asOf).length;
    const exec = project.executionStartAt ? isoToDateVN(project.executionStartAt.toISOString()) : null;
    const execEnd = project.executionEndAt ? isoToDateVN(project.executionEndAt.toISOString()) : exec;
    const starts = planned.map((plan) => plan.plannedStartOn!).sort();
    const ends = planned.map((plan) => plan.plannedEndOn!).sort();
    const start = [starts[0], exec].filter(Boolean).sort()[0] ?? null;
    const end = [ends[ends.length - 1], execEnd].filter(Boolean).sort().at(-1) ?? null;
    const isMember = project.members.some((m) => m.userId === user.id) || user.role === "ADMIN";
    const fixedConflicts = evaluateTimeline({ ...projectStore, milestoneConstraints: projectStore.constraints, plans, tasks: project.tasks })
      .filter((c) => c.kind === "FIXED_MILESTONE").length;
    const reasons = [
      { kind: "MISSING_PLAN" as const, count: unplanned },
      { kind: "MISSING_ASSIGNEE" as const, count: missingAssignee },
      { kind: "DEADLINE_CONFLICT" as const, count: deadlineConflicts },
      { kind: "FIXED_MILESTONE" as const, count: fixedConflicts },
    ].filter((reason) => reason.count > 0);
    const team = project.responsibleTeam ?? project.account?.team ?? null;
    return {
      key: `p_${hash(project.id).toString(36)}`,
      name: project.name,
      teamLabel: team?.name ?? null,
      status: project.status,
      sourceKind: project.status === "BIDDING" ? "BIDDING" : "PROJECT",
      workInterval: start && end ? { start, end } : null,
      eventDate: pickEventDate(asOf, projectStore.milestones.filter((m) => m.isEventDay).map((m) => m.onDate)) ?? exec,
      milestones: projectStore.milestones.map(({ onDate, title, isFixed, isEventDay }) => ({ onDate, title, isFixed, isEventDay })),
      people: project.members
        .filter((m) => m.user.isActive)
        .map((m) => ({ userId: m.user.id, name: m.user.name, avatarUrl: m.user.avatarUrl, roleLabel: null })),
      openTasks: open.length,
      overdueTasks: overdue,
      unplannedTasks: unplanned,
      sourceHref: isMember ? `/projects/${project.id}?view=gantt` : null,
      reasons,
    };
  });
  return { asOf, programs, teams: teams.map((t) => ({ id: t.id, label: t.name })) };
}

async function overview(filters: PortfolioFilters): Promise<ActionResult<PortfolioOverviewDTO>> {
  const { asOf, programs, teams } = await loadPrograms(filters);
  const weekEnd = addDays(asOf, 6);
  const running = programs.filter((p) => p.status === "ON_PROCESS");
  const launching = programs.filter((p) => p.eventDate && p.eventDate >= asOf && p.eventDate <= weekEnd);
  const unassigned = programs.filter((p) => p.reasons.some((r) => r.kind === "MISSING_ASSIGNEE") || p.people.length === 0);
  const overdue = programs.filter((p) => p.overdueTasks > 0);
  const needsDecision = programs
    .filter((p) => p.reasons.length > 0)
    .sort((a, b) => b.reasons.reduce((s, r) => s + r.count, 0) - a.reasons.reduce((s, r) => s + r.count, 0));
  const focusList =
    filters.focus === "running" ? running
      : filters.focus === "overdue" ? overdue
        : filters.focus === "launch7" ? launching
          : filters.focus === "unassigned" ? unassigned
            : needsDecision;
  return {
    ok: true,
    data: {
      asOf,
      kpis: {
        running: running.length,
        overdueTasks: programs.reduce((sum, p) => sum + p.overdueTasks, 0),
        launchingIn7Days: launching.length,
        missingAssignment: unassigned.length,
      },
      focusList,
      needsDecision,
      upcoming: programs
        .filter((p) => p.eventDate && p.eventDate >= asOf)
        .sort((a, b) => a.eventDate!.localeCompare(b.eventDate!))
        .slice(0, 8),
      teams,
    },
  };
}

async function schedule(filters: PortfolioFilters): Promise<ActionResult<CompanyScheduleDTO>> {
  const { asOf, programs, teams } = await loadPrograms(filters);
  const rows = programs.filter((p) => p.workInterval && rangeOverlaps(p.workInterval.start, p.workInterval.end, filters.from, filters.to));
  const noDate = programs.filter((p) => !p.workInterval);
  const peopleMap = new Map<string, { userId: string; name: string; avatarUrl: string | null }>();
  for (const program of programs) for (const person of program.people) peopleMap.set(person.userId, person);
  const counts = await countsFor([...peopleMap.keys()], filters.from, filters.to);
  const people = [...peopleMap.values()]
    .map((person) => ({
      ...person,
      counts: counts.counts.filter((c) => c.userId === person.userId).map(({ date, count }) => ({ date, count })),
      unplanned: counts.unplanned.find((u) => u.userId === person.userId)?.count ?? 0,
    }))
    .filter((person) => person.counts.length > 0 || person.unplanned > 0)
    .sort((a, b) => a.name.localeCompare(b.name, "vi"));
  return { ok: true, data: { asOf, range: { from: filters.from, to: filters.to }, rows, noDate, people, teams } };
}

// ---------- W-55: template timeline sự kiện ----------

type StoredTemplate = Omit<TimelineTemplateDTO, "isMine" | "canEdit" | "ownerName" | "taskCount" | "span"> & { ownerId: string | null; ownerName: string };

function seedTemplates(): StoredTemplate[] {
  const gala: StoredTemplate = {
    id: "tpl_mock_gala",
    name: "Gala dinner khách hàng",
    kind: "GALA",
    ownerId: null,
    ownerName: "Mẫu có sẵn",
    shared: true,
    version: 1,
    groups: [
      { key: "doc", name: "Hồ sơ và hợp đồng", parentKey: null },
      { key: "program", name: "Kịch bản và chương trình", parentKey: null },
      { key: "design", name: "Thiết kế và sản xuất", parentKey: null },
      { key: "logistics", name: "Hậu cần", parentKey: null },
      { key: "run", name: "Tổng duyệt và vận hành", parentKey: null },
      { key: "after", name: "Sau sự kiện", parentKey: null },
    ],
    tasks: [
      { key: "quote", title: "Gửi báo giá", groupKey: "doc", startOffset: -45, endOffset: -43 },
      { key: "quote-fb", title: "Khách phản hồi báo giá", groupKey: "doc", startOffset: -42, endOffset: -41 },
      { key: "contract", title: "Ký hợp đồng", groupKey: "doc", startOffset: -40, endOffset: -38, taskTemplateId: "tt_mock_contract" },
      { key: "venue", title: "Chốt địa điểm", groupKey: "logistics", startOffset: -40, endOffset: -35 },
      { key: "script", title: "Kịch bản tổng", groupKey: "program", startOffset: -37, endOffset: -30 },
      { key: "script-ok", title: "Khách duyệt kịch bản", groupKey: "program", startOffset: -29, endOffset: -27 },
      { key: "mc", title: "MC script", groupKey: "program", startOffset: -26, endOffset: -20 },
      { key: "kv", title: "Key visual", groupKey: "design", startOffset: -37, endOffset: -30 },
      { key: "kv-ok", title: "Khách duyệt KV", groupKey: "design", startOffset: -29, endOffset: -28 },
      { key: "artwork", title: "Triển khai thiết kế ấn phẩm", groupKey: "design", startOffset: -27, endOffset: -18 },
      { key: "print", title: "Sản xuất và in ấn", groupKey: "design", startOffset: -17, endOffset: -8, taskTemplateId: "tt_mock_print" },
      { key: "av", title: "Thuê âm thanh ánh sáng", groupKey: "logistics", startOffset: -21, endOffset: -14, taskTemplateId: "tt_mock_vendor" },
      { key: "rundown", title: "Rundown chi tiết", groupKey: "run", startOffset: -14, endOffset: -7 },
      { key: "rehearsal", title: "Tổng duyệt", groupKey: "run", startOffset: -1, endOffset: -1 },
      { key: "operate", title: "Vận hành sự kiện", groupKey: "run", startOffset: 0, endOffset: 0 },
      { key: "handover", title: "Nghiệm thu và bàn giao", groupKey: "after", startOffset: 1, endOffset: 5 },
      { key: "report", title: "Báo cáo sau sự kiện", groupKey: "after", startOffset: 3, endOffset: 7 },
    ],
    milestones: [
      { key: "m-contract", title: "Ký hợp đồng", offset: -38, isFixed: false, isEventDay: false },
      { key: "m-script", title: "Chốt kịch bản", offset: -27, isFixed: false, isEventDay: false },
      { key: "m-event", title: "Ngày sự kiện", offset: 0, isFixed: true, isEventDay: true },
    ],
    dependencies: [
      { predecessorKey: "quote", successorKey: "quote-fb", type: "FS", lagWorkingDays: 0 },
      { predecessorKey: "quote-fb", successorKey: "contract", type: "FS", lagWorkingDays: 0 },
      { predecessorKey: "script", successorKey: "script-ok", type: "FS", lagWorkingDays: 0 },
      { predecessorKey: "script-ok", successorKey: "mc", type: "FS", lagWorkingDays: 0 },
      { predecessorKey: "kv", successorKey: "kv-ok", type: "FS", lagWorkingDays: 0 },
      { predecessorKey: "kv-ok", successorKey: "artwork", type: "FS", lagWorkingDays: 0 },
      { predecessorKey: "artwork", successorKey: "print", type: "FS", lagWorkingDays: 0 },
      { predecessorKey: "rundown", successorKey: "rehearsal", type: "FS", lagWorkingDays: 0 },
      { predecessorKey: "rehearsal", successorKey: "operate", type: "FS", lagWorkingDays: 0 },
      { predecessorKey: "operate", successorKey: "handover", type: "FS", lagWorkingDays: 0 },
    ],
  };
  const conference: StoredTemplate = {
    id: "tpl_mock_conference",
    name: "Hội nghị khách hàng 1 ngày",
    kind: "CONFERENCE",
    ownerId: null,
    ownerName: "Mẫu có sẵn",
    shared: true,
    version: 1,
    groups: [
      { key: "prep", name: "Chuẩn bị", parentKey: null },
      { key: "comms", name: "Truyền thông", parentKey: null },
      { key: "run", name: "Triển khai", parentKey: null },
    ],
    tasks: [
      { key: "agenda", title: "Chốt agenda và diễn giả", groupKey: "prep", startOffset: -30, endOffset: -24 },
      { key: "invite", title: "Gửi thư mời", groupKey: "comms", startOffset: -21, endOffset: -19 },
      { key: "rsvp", title: "Theo dõi xác nhận tham dự", groupKey: "comms", startOffset: -18, endOffset: -3 },
      { key: "slides", title: "Thu slide diễn giả", groupKey: "prep", startOffset: -10, endOffset: -4 },
      { key: "checkin", title: "Chuẩn bị check-in", groupKey: "run", startOffset: -5, endOffset: -2 },
      { key: "operate", title: "Vận hành hội nghị", groupKey: "run", startOffset: 0, endOffset: 0 },
      { key: "thanks", title: "Gửi thư cảm ơn và tài liệu", groupKey: "comms", startOffset: 1, endOffset: 2 },
    ],
    milestones: [{ key: "m-event", title: "Ngày hội nghị", offset: 0, isFixed: true, isEventDay: true }],
    dependencies: [
      { predecessorKey: "agenda", successorKey: "invite", type: "FS", lagWorkingDays: 0 },
      { predecessorKey: "invite", successorKey: "rsvp", type: "SS", lagWorkingDays: 1 },
    ],
  };
  return [gala, conference];
}

const templateStore = globalThis as unknown as { __workloadTemplates?: StoredTemplate[] };
function templates(): StoredTemplate[] {
  return (templateStore.__workloadTemplates ??= seedTemplates());
}

function summarize(template: StoredTemplate, user: { id: string; role: string }): TimelineTemplateSummaryDTO {
  const offsets = template.tasks.flatMap((task) => [task.startOffset, task.endOffset]);
  return {
    id: template.id,
    name: template.name,
    kind: template.kind,
    ownerName: template.ownerName,
    isMine: template.ownerId === user.id,
    shared: template.shared,
    taskCount: template.tasks.length,
    span: offsets.length ? [Math.min(...offsets), Math.max(...offsets)] : null,
    canEdit: template.ownerId === user.id || user.role === "ADMIN",
    version: template.version,
  };
}

function visibleTemplate(id: string, user: { id: string }) {
  const template = templates().find((item) => item.id === id);
  return template && (template.shared || template.ownerId === user.id) ? template : null;
}

function draftFrom(template: StoredTemplate, eventDate: ISODate, projectStore: ProjectStore, asOf: ISODate, user: { id: string }): TemplateDraftDTO {
  const tasks = template.tasks.map((task) => {
    const linked = task.taskTemplateId ? visibleTaskTemplate(task.taskTemplateId, user) : null;
    const taskTemplate = linked ? { id: linked.id, name: linked.name, stepCount: linked.steps.length } : null;
    const start = templateDate(eventDate, task.startOffset, projectStore.calendar);
    const end = templateDate(eventDate, task.endOffset, projectStore.calendar);
    const plannedEndOn = end.date < start.date ? start.date : end.date;
    return { ...task, plannedStartOn: start.date, plannedEndOn, shifted: start.shifted || end.shifted, inPast: plannedEndOn < asOf, taskTemplate };
  });
  const existing = new Set(projectStore.groups.map((group) => group.name.trim().toLowerCase()));
  return {
    templateId: template.id,
    eventDate,
    groups: template.groups,
    tasks,
    milestones: template.milestones.map((milestone) => ({ ...milestone, onDate: templateDate(eventDate, milestone.offset, projectStore.calendar).date })),
    dependencyCount: template.dependencies.length,
    reusedGroupNames: template.groups.filter((group) => existing.has(group.name.trim().toLowerCase())).map((group) => group.name),
  };
}

const templateApi: Pick<WorkloadStageAApi, "listTemplates" | "previewTemplate" | "applyTemplate" | "saveTemplate" | "deleteTemplate"> = {
  async listTemplates() {
    const user = await requireUser();
    const list = templates()
      .filter((template) => template.shared || template.ownerId === user.id)
      .map((template) => summarize(template, user))
      .sort((a, b) => Number(b.isMine) - Number(a.isMine) || a.name.localeCompare(b.name, "vi"));
    return { ok: true, data: list };
  },

  async previewTemplate({ projectId, templateId, eventDate }) {
    const ctx = await structureAccess(projectId);
    if (!ctx) return { ok: false, code: "NOT_FOUND", message: "Không tìm thấy dự án" };
    const template = visibleTemplate(templateId, ctx.access.user);
    if (!template) return { ok: false, code: "NOT_FOUND", message: "Không tìm thấy template" };
    if (!isISODate(eventDate)) return { ok: false, code: "INVALID", message: "Cần ngày sự kiện" };
    return { ok: true, data: draftFrom(template, eventDate, ctx.projectStore, todayVN(), ctx.access.user) };
  },

  async applyTemplate(input) {
    const ctx = await structureAccess(input.projectId);
    if (!ctx?.access.canEditStructure) return { ok: false, code: "FORBIDDEN", message: "Bạn không có quyền tạo việc trong dự án này" };
    const template = visibleTemplate(input.templateId, ctx.access.user);
    if (!template) return { ok: false, code: "NOT_FOUND", message: "Không tìm thấy template" };
    if (template.version !== input.templateVersion) return { ok: false, code: "STALE", message: "Template vừa được sửa, hãy mở lại" };
    if (!isISODate(input.eventDate)) return { ok: false, code: "INVALID", message: "Cần ngày sự kiện" };
    const chosen = new Set(input.taskKeys);
    if (!chosen.size) return { ok: false, code: "INVALID", message: "Chọn ít nhất một việc" };
    const { projectStore, access } = ctx;
    const draft = draftFrom(template, input.eventDate, projectStore, todayVN(), access.user);

    await freezeSeededPlans(input.projectId, projectStore.groups);
    // Giai đoạn: dùng lại nhóm trùng tên, còn lại tạo mới theo thứ tự template.
    const groupIdByKey = new Map<string, string>();
    // Chỉ tạo giai đoạn có việc được chọn (kể cả nhóm cha của nó).
    const needed = new Set<string>();
    for (const task of template.tasks) {
      let key = chosen.has(task.key) ? task.groupKey : null;
      while (key && !needed.has(key)) {
        needed.add(key);
        key = template.groups.find((group) => group.key === key)?.parentKey ?? null;
      }
    }
    for (const group of template.groups) {
      if (!needed.has(group.key)) continue;
      const same = projectStore.groups.find((item) => item.name.trim().toLowerCase() === group.name.trim().toLowerCase());
      if (same) {
        groupIdByKey.set(group.key, same.id);
        continue;
      }
      const created: TimelineGroupDTO = {
        id: nextId("grp"),
        projectId: input.projectId,
        parentId: group.parentKey ? groupIdByKey.get(group.parentKey) ?? null : null,
        kind: group.parentKey ? "SCOPE" : "PHASE",
        name: group.name,
        sortOrder: projectStore.groups.length + 1,
        version: 1,
      };
      projectStore.groups.push(created);
      groupIdByKey.set(group.key, created.id);
    }

    // Task thật (dùng chung Kanban), MOCK ghi thẳng Prisma; backend làm trong một transaction có audit.
    const last = await prisma.task.findFirst({ where: { projectId: input.projectId }, orderBy: { order: "desc" }, select: { order: true } });
    const picked = draft.tasks.filter((task) => chosen.has(task.key));
    const created = await prisma.$transaction(
      picked.map((task, index) =>
        prisma.task.create({
          data: { title: task.title, projectId: input.projectId, creatorId: access.user.id, status: "TODO", order: (last?.order ?? 0) + index + 1 },
          select: { id: true },
        }),
      ),
    );
    const taskIdByKey = new Map<string, string>();
    picked.forEach((task, index) => {
      const id = created[index].id;
      taskIdByKey.set(task.key, id);
      store.plans.set(id, { plannedStartOn: task.plannedStartOn, plannedEndOn: task.plannedEndOn, groupId: task.groupKey ? groupIdByKey.get(task.groupKey) ?? null : null, planningVersion: 1 });
    });

    // W-63: việc có template việc gắn kèm thì tự kèm checklist và việc con, neo theo ngày kết thúc kế hoạch.
    const subtaskIds: string[] = [];
    for (const task of picked) {
      const linked = task.taskTemplate ? visibleTaskTemplate(task.taskTemplate.id, access.user) : null;
      if (!linked) continue;
      const row = await prisma.task.findUnique({ where: { id: taskIdByKey.get(task.key)! }, select: taskSelect });
      if (row) subtaskIds.push(...(await addStepsTo(row, linked.steps, access.user.id, projectStore, task.plannedEndOn)));
    }

    // Mốc: bỏ qua mốc đã có cùng tên và ngày, hoặc ngày sự kiện đã có.
    for (const milestone of draft.milestones) {
      const duplicate = projectStore.milestones.some(
        (item) => item.onDate === milestone.onDate && (item.title === milestone.title || (milestone.isEventDay && item.isEventDay)),
      );
      if (duplicate) continue;
      projectStore.milestones.push({
        id: nextId("ms"),
        projectId: input.projectId,
        title: milestone.title,
        onDate: milestone.onDate,
        isFixed: milestone.isFixed,
        isEventDay: milestone.isEventDay,
        version: 1,
      });
    }

    for (const dep of template.dependencies) {
      const predecessorId = taskIdByKey.get(dep.predecessorKey);
      const successorId = taskIdByKey.get(dep.successorKey);
      if (!predecessorId || !successorId) continue;
      projectStore.dependencies.push({ id: nextId("dep"), predecessorId, successorId, type: dep.type, lagWorkingDays: dep.lagWorkingDays, version: 1 });
    }
    return { ok: true, data: { createdTaskIds: [...created.map((task) => task.id), ...subtaskIds] } };
  },

  async saveTemplate(input) {
    const user = await requireUser();
    const name = input.name.trim();
    if (!name) return { ok: false, code: "INVALID", message: "Cần tên template" };
    if (input.id) {
      const existing = templates().find((item) => item.id === input.id);
      if (!existing) return { ok: false, code: "NOT_FOUND", message: "Không tìm thấy template" };
      if (existing.ownerId !== user.id && user.role !== "ADMIN") return { ok: false, code: "FORBIDDEN", message: "Chỉ người tạo hoặc Admin sửa được template" };
      if (existing.version !== input.expectedVersion) return { ok: false, code: "STALE", message: "Template vừa được sửa, hãy tải lại" };
      Object.assign(existing, { name, kind: input.kind, shared: input.shared, version: existing.version + 1 });
      return { ok: true, data: summarize(existing, user) };
    }
    if (!input.projectId) return { ok: false, code: "INVALID", message: "Cần dự án nguồn" };
    const ctx = await structureAccess(input.projectId);
    if (!ctx) return { ok: false, code: "NOT_FOUND", message: "Không tìm thấy dự án" };
    const { projectStore, access } = ctx;
    const exec = access.project.executionStartAt ? isoToDateVN(access.project.executionStartAt.toISOString()) : null;
    const eventDate = pickEventDate(todayVN(), projectStore.milestones.filter((m) => m.isEventDay).map((m) => m.onDate)) ?? exec;
    if (!eventDate) return { ok: false, code: "INVALID", message: "Dự án chưa có ngày sự kiện để tính T-n" };
    const tasks = await prisma.task.findMany({ where: { projectId: input.projectId, status: { not: "CANCELLED" } }, select: taskSelect, orderBy: { order: "asc" } });
    const keyOf = new Map<string, string>();
    const templateTasks: TemplateTaskDTO[] = [];
    for (const task of tasks) {
      const plan = planFor(task, projectStore.groups);
      if (!plan.plannedStartOn || !plan.plannedEndOn || steps().parent.has(task.id)) continue;
      const key = `t${templateTasks.length + 1}`;
      keyOf.set(task.id, key);
      templateTasks.push({
        key,
        title: task.title,
        groupKey: plan.groupId,
        startOffset: diffDays(eventDate, plan.plannedStartOn),
        endOffset: diffDays(eventDate, plan.plannedEndOn),
      });
    }
    if (!templateTasks.length) return { ok: false, code: "INVALID", message: "Dự án chưa có việc nào có lịch" };
    const created: StoredTemplate = {
      id: nextId("tpl"),
      name,
      kind: input.kind,
      ownerId: user.id,
      ownerName: user.name,
      shared: input.shared,
      version: 1,
      groups: projectStore.groups.map((group) => ({ key: group.id, name: group.name, parentKey: group.parentId })),
      tasks: templateTasks,
      milestones: projectStore.milestones.map((milestone) => ({
        key: milestone.id,
        title: milestone.title,
        offset: diffDays(eventDate, milestone.onDate),
        isFixed: milestone.isFixed,
        isEventDay: milestone.isEventDay,
      })),
      dependencies: projectStore.dependencies
        .filter((dep) => keyOf.has(dep.predecessorId) && keyOf.has(dep.successorId))
        .map((dep) => ({ predecessorKey: keyOf.get(dep.predecessorId)!, successorKey: keyOf.get(dep.successorId)!, type: dep.type, lagWorkingDays: dep.lagWorkingDays })),
    };
    templates().push(created);
    return { ok: true, data: summarize(created, user) };
  },

  async deleteTemplate({ id, expectedVersion }) {
    const user = await requireUser();
    const existing = templates().find((item) => item.id === id);
    if (!existing) return { ok: false, code: "NOT_FOUND", message: "Không tìm thấy template" };
    if (existing.ownerId !== user.id && user.role !== "ADMIN") return { ok: false, code: "FORBIDDEN", message: "Chỉ người tạo hoặc Admin xoá được template" };
    if (existing.version !== expectedVersion) return { ok: false, code: "STALE", message: "Template vừa được sửa, hãy tải lại" };
    templateStore.__workloadTemplates = templates().filter((item) => item.id !== id);
    return { ok: true, data: null };
  },
};

// ---------- W-63: template việc, checklist, việc con ----------

type StoredTaskTemplate = { id: string; name: string; ownerId: string | null; ownerName: string; shared: boolean; version: number; steps: TaskTemplateStepDTO[] };
type StepStore = { checklist: Map<string, ChecklistItemDTO[]>; parent: Map<string, string>; templates: StoredTaskTemplate[] };

function seedTaskTemplates(): StoredTaskTemplate[] {
  const base = { ownerId: null, ownerName: "Mẫu có sẵn", shared: true, version: 1 };
  const steps = (list: [string, TaskTemplateStepDTO["kind"], number | null, string][]) =>
    list.map(([title, kind, dueOffset, roleLabel], index) => ({ key: `s${index + 1}`, title, kind, dueOffset, roleLabel }));
  return [
    {
      ...base,
      id: "tt_mock_contract",
      name: "Hợp đồng",
      steps: steps([
        ["Gửi báo giá", "CHECKLIST", -10, "AM"],
        ["Khách duyệt báo giá", "CHECKLIST", -7, "AM"],
        ["Soạn hợp đồng", "SUBTASK", -5, "Pháp chế"],
        ["Khách ký hợp đồng", "CHECKLIST", -2, "AM"],
        ["Đóng dấu và lưu hồ sơ", "CHECKLIST", 0, "Hành chính"],
        ["Thu tiền cọc", "SUBTASK", 3, "Kế toán"],
      ]),
    },
    {
      ...base,
      id: "tt_mock_print",
      name: "Sản xuất ấn phẩm",
      steps: steps([
        ["Chốt số lượng và quy cách", "CHECKLIST", -9, "AE"],
        ["Lấy báo giá nhà in", "SUBTASK", -8, "Mua hàng"],
        ["Duyệt bản in thử", "CHECKLIST", -4, "Thiết kế"],
        ["In và nghiệm thu", "SUBTASK", -1, "Sản xuất"],
        ["Giao tới địa điểm", "CHECKLIST", 0, "Hậu cần"],
      ]),
    },
    {
      ...base,
      id: "tt_mock_vendor",
      name: "Thuê nhà cung cấp",
      steps: steps([
        ["Gửi brief", "CHECKLIST", -10, "AE"],
        ["Thu 3 báo giá", "SUBTASK", -7, "Mua hàng"],
        ["Chọn và ký nhà cung cấp", "CHECKLIST", -5, "AM"],
        ["Xác nhận lịch setup", "CHECKLIST", -1, "Hậu cần"],
      ]),
    },
  ];
}

const stepGlobal = globalThis as unknown as { __workloadTaskStepsV2?: StepStore };
function steps(): StepStore {
  return (stepGlobal.__workloadTaskStepsV2 ??= { checklist: new Map(), parent: new Map(), templates: seedTaskTemplates() });
}

function summarizeTaskTemplate(template: StoredTaskTemplate, user: { id: string; role: string }): TaskTemplateSummaryDTO {
  return {
    id: template.id,
    name: template.name,
    ownerName: template.ownerName,
    isMine: template.ownerId === user.id,
    shared: template.shared,
    canEdit: template.ownerId === user.id || user.role === "ADMIN",
    checklistCount: template.steps.filter((step) => step.kind === "CHECKLIST").length,
    subtaskCount: template.steps.filter((step) => step.kind === "SUBTASK").length,
    version: template.version,
  };
}

function visibleTaskTemplate(id: string, user: { id: string }) {
  const template = steps().templates.find((item) => item.id === id);
  return template && (template.shared || template.ownerId === user.id) ? template : null;
}

function anchorOf(task: TaskRow, projectStore: ProjectStore): ISODate | null {
  return planFor(task, projectStore.groups).plannedEndOn ?? (task.dueDate ? isoToDateVN(task.dueDate.toISOString()) : null);
}

/** Tạo checklist và việc con cho một việc. Dùng chung cho áp template việc và áp template sự kiện. */
async function addStepsTo(
  parent: TaskRow,
  list: TaskTemplateStepDTO[],
  userId: string,
  projectStore: ProjectStore,
  anchorOverride?: ISODate | null,
  assignees: Record<string, string | null> = {},
) {
  const anchor = anchorOverride !== undefined ? anchorOverride : anchorOf(parent, projectStore);
  const dateOf = (offset: number | null) => (offset === null || !anchor ? null : templateDate(anchor, offset, projectStore.calendar).date);
  const items = steps().checklist.get(parent.id) ?? [];
  for (const step of list.filter((item) => item.kind === "CHECKLIST")) {
    items.push({
      id: nextId("chk"),
      taskId: parent.id,
      title: step.title,
      done: false,
      dueOn: dateOf(step.dueOffset),
      assigneeId: assignees[step.key] ?? null,
      sortOrder: items.length + 1,
      version: 1,
    });
  }
  steps().checklist.set(parent.id, items);
  const subs = list.filter((item) => item.kind === "SUBTASK");
  if (!subs.length || !parent.projectId) return [] as string[];
  const parentPlan = planFor(parent, projectStore.groups);
  const last = await prisma.task.findFirst({ where: { projectId: parent.projectId }, orderBy: { order: "desc" }, select: { order: true } });
  const created = await prisma.$transaction(
    subs.map((step, index) =>
      prisma.task.create({
        data: { title: step.title, projectId: parent.projectId!, creatorId: userId, assigneeId: assignees[step.key] ?? parent.assigneeId, status: "TODO", order: (last?.order ?? 0) + index + 1 },
        select: { id: true },
      }),
    ),
  );
  subs.forEach((step, index) => {
    const id = created[index].id;
    const date = dateOf(step.dueOffset);
    steps().parent.set(id, parent.id);
    store.plans.set(id, { plannedStartOn: date, plannedEndOn: date, groupId: parentPlan.groupId, planningVersion: date ? 1 : 0 });
  });
  return created.map((task) => task.id);
}

async function stepContext(taskId: string) {
  const task = await prisma.task.findUnique({ where: { id: taskId }, select: taskSelect });
  if (!task?.projectId) return null;
  const access = await projectAccess(task.projectId);
  if (!access) return null;
  return { task, access, projectStore: ensureProject(task.projectId, access.project.executionStartAt) };
}

async function stepsDTO(task: TaskRow, canEdit: boolean, projectStore: ProjectStore): Promise<TaskStepsDTO> {
  const childIds = [...steps().parent].filter(([, parentId]) => parentId === task.id).map(([id]) => id);
  const children = childIds.length ? await prisma.task.findMany({ where: { id: { in: childIds }, status: { not: "CANCELLED" } }, select: taskSelect }) : [];
  const parentId = steps().parent.get(task.id) ?? null;
  return {
    taskId: task.id,
    parentTaskId: parentId,
    checklist: [...(steps().checklist.get(task.id) ?? [])].sort((a, b) => a.sortOrder - b.sortOrder),
    subtasks: children
      .map((child) => ({ taskId: child.id, title: child.title, status: child.status, assigneeId: child.assigneeId, plannedEndOn: planFor(child, projectStore.groups).plannedEndOn }))
      .sort((a, b) => (a.plannedEndOn ?? "9999").localeCompare(b.plannedEndOn ?? "9999")),
    anchorDate: anchorOf(task, projectStore),
    canEdit,
  };
}

function stepSummaries(tasks: TaskRow[]): TaskStepSummaryDTO[] {
  const ids = new Set(tasks.map((task) => task.id));
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const result = new Map<string, TaskStepSummaryDTO>();
  const entry = (taskId: string) => {
    let item = result.get(taskId);
    if (!item) result.set(taskId, (item = { taskId, parentTaskId: null, checklistDone: 0, checklistTotal: 0, subtaskDone: 0, subtaskTotal: 0 }));
    return item;
  };
  for (const [taskId, items] of steps().checklist) {
    if (!ids.has(taskId) || !items.length) continue;
    const item = entry(taskId);
    item.checklistTotal = items.length;
    item.checklistDone = items.filter((check) => check.done).length;
  }
  for (const [childId, parentId] of steps().parent) {
    const child = byId.get(childId);
    if (!child || !ids.has(parentId) || child.status === "CANCELLED") continue;
    entry(childId).parentTaskId = parentId;
    const parent = entry(parentId);
    parent.subtaskTotal += 1;
    if (child.status === "DONE") parent.subtaskDone += 1;
  }
  return [...result.values()];
}

function findChecklistItem(id: string) {
  for (const items of steps().checklist.values()) {
    const item = items.find((entry) => entry.id === id);
    if (item) return { items, item };
  }
  return null;
}

const taskTemplateApi: Pick<
  WorkloadStageAApi,
  | "listTaskTemplates"
  | "getTaskTemplate"
  | "saveTaskTemplate"
  | "deleteTaskTemplate"
  | "getTaskSteps"
  | "applyTaskTemplate"
  | "saveChecklistItem"
  | "deleteChecklistItem"
  | "addSubtask"
> = {
  async listTaskTemplates() {
    const user = await requireUser();
    const list = steps()
      .templates.filter((template) => template.shared || template.ownerId === user.id)
      .map((template) => summarizeTaskTemplate(template, user))
      .sort((a, b) => Number(b.isMine) - Number(a.isMine) || a.name.localeCompare(b.name, "vi"));
    return { ok: true, data: list };
  },

  async getTaskTemplate({ id }) {
    const user = await requireUser();
    const template = visibleTaskTemplate(id, user);
    if (!template) return { ok: false, code: "NOT_FOUND", message: "Không tìm thấy template việc" };
    return { ok: true, data: { ...summarizeTaskTemplate(template, user), steps: template.steps } };
  },

  async saveTaskTemplate(input) {
    const user = await requireUser();
    const name = input.name.trim();
    if (!name) return { ok: false, code: "INVALID", message: "Cần tên template" };
    const cleaned = input.steps
      .map((step) => ({ ...step, title: step.title.trim() }))
      .filter((step) => step.title)
      .map((step, index) => ({ ...step, key: `s${index + 1}` }));
    if (!cleaned.length) return { ok: false, code: "INVALID", message: "Cần ít nhất một bước" };
    if (input.id) {
      const existing = steps().templates.find((item) => item.id === input.id);
      if (!existing) return { ok: false, code: "NOT_FOUND", message: "Không tìm thấy template việc" };
      if (existing.ownerId !== user.id && user.role !== "ADMIN") return { ok: false, code: "FORBIDDEN", message: "Chỉ người tạo hoặc Admin sửa được template" };
      if (existing.version !== input.expectedVersion) return { ok: false, code: "STALE", message: "Template vừa được sửa, hãy tải lại" };
      Object.assign(existing, { name, shared: input.shared, steps: cleaned, version: existing.version + 1 });
      return { ok: true, data: summarizeTaskTemplate(existing, user) };
    }
    const created: StoredTaskTemplate = { id: nextId("tt"), name, ownerId: user.id, ownerName: user.name, shared: input.shared, version: 1, steps: cleaned };
    steps().templates.push(created);
    return { ok: true, data: summarizeTaskTemplate(created, user) };
  },

  async deleteTaskTemplate({ id, expectedVersion }) {
    const user = await requireUser();
    const existing = steps().templates.find((item) => item.id === id);
    if (!existing) return { ok: false, code: "NOT_FOUND", message: "Không tìm thấy template việc" };
    if (existing.ownerId !== user.id && user.role !== "ADMIN") return { ok: false, code: "FORBIDDEN", message: "Chỉ người tạo hoặc Admin xoá được template" };
    if (existing.version !== expectedVersion) return { ok: false, code: "STALE", message: "Template vừa được sửa, hãy tải lại" };
    steps().templates = steps().templates.filter((item) => item.id !== id);
    return { ok: true, data: null };
  },

  async getTaskSteps({ taskId }) {
    const ctx = await stepContext(taskId);
    if (!ctx) return { ok: false, code: "NOT_FOUND", message: "Không tìm thấy việc" };
    return { ok: true, data: await stepsDTO(ctx.task, ctx.access.canEdit, ctx.projectStore) };
  },

  async applyTaskTemplate(input) {
    const ctx = await stepContext(input.taskId);
    if (!ctx) return { ok: false, code: "NOT_FOUND", message: "Không tìm thấy việc" };
    if (!ctx.access.canEdit) return { ok: false, code: "FORBIDDEN", message: "Bạn không có quyền sửa việc này" };
    const template = visibleTaskTemplate(input.templateId, ctx.access.user);
    if (!template) return { ok: false, code: "NOT_FOUND", message: "Không tìm thấy template việc" };
    if (template.version !== input.templateVersion) return { ok: false, code: "STALE", message: "Template vừa được sửa, hãy mở lại" };
    const chosen = template.steps.filter((step) => input.stepKeys.includes(step.key));
    if (!chosen.length) return { ok: false, code: "INVALID", message: "Chọn ít nhất một bước" };
    if (steps().parent.has(ctx.task.id) && chosen.some((step) => step.kind === "SUBTASK")) {
      return { ok: false, code: "INVALID", message: "Việc con không có việc con được" };
    }
    const memberIds = new Set(ctx.access.project.members.map((member) => member.userId));
    if (Object.values(input.assignees).some((id) => id && !memberIds.has(id))) {
      return { ok: false, code: "INVALID", message: "PIC phải là thành viên dự án" };
    }
    await addStepsTo(ctx.task, chosen, ctx.access.user.id, ctx.projectStore, undefined, input.assignees);
    return { ok: true, data: await stepsDTO(ctx.task, true, ctx.projectStore) };
  },

  async saveChecklistItem(input) {
    const ctx = await stepContext(input.taskId);
    if (!ctx) return { ok: false, code: "NOT_FOUND", message: "Không tìm thấy việc" };
    if (!ctx.access.canEdit) return { ok: false, code: "FORBIDDEN", message: "Bạn không có quyền sửa việc này" };
    const title = input.title.trim();
    if (!title) return { ok: false, code: "INVALID", message: "Cần tên bước" };
    if (input.dueOn && !isISODate(input.dueOn)) return { ok: false, code: "INVALID", message: "Ngày không hợp lệ" };
    if (input.assigneeId && !ctx.access.project.members.some((member) => member.userId === input.assigneeId)) {
      return { ok: false, code: "INVALID", message: "PIC phải là thành viên dự án" };
    }
    if (input.id) {
      const found = findChecklistItem(input.id);
      if (!found || found.item.taskId !== input.taskId) return { ok: false, code: "NOT_FOUND", message: "Không tìm thấy bước" };
      if (found.item.version !== input.expectedVersion) return { ok: false, code: "STALE", message: "Bước vừa được người khác cập nhật" };
      Object.assign(found.item, { title, done: input.done, dueOn: input.dueOn, assigneeId: input.assigneeId, version: found.item.version + 1 });
      return { ok: true, data: { ...found.item } };
    }
    const items = steps().checklist.get(input.taskId) ?? [];
    const created: ChecklistItemDTO = {
      id: nextId("chk"),
      taskId: input.taskId,
      title,
      done: input.done,
      dueOn: input.dueOn,
      assigneeId: input.assigneeId,
      sortOrder: items.length + 1,
      version: 1,
    };
    items.push(created);
    steps().checklist.set(input.taskId, items);
    return { ok: true, data: created };
  },

  async deleteChecklistItem({ id, expectedVersion }) {
    const found = findChecklistItem(id);
    if (!found) return { ok: false, code: "NOT_FOUND", message: "Không tìm thấy bước" };
    const ctx = await stepContext(found.item.taskId);
    if (!ctx?.access.canEdit) return { ok: false, code: "FORBIDDEN", message: "Bạn không có quyền sửa việc này" };
    if (found.item.version !== expectedVersion) return { ok: false, code: "STALE", message: "Bước vừa được người khác cập nhật" };
    steps().checklist.set(found.item.taskId, found.items.filter((item) => item.id !== id));
    return { ok: true, data: null };
  },

  async addSubtask({ parentTaskId, title }) {
    const ctx = await stepContext(parentTaskId);
    if (!ctx) return { ok: false, code: "NOT_FOUND", message: "Không tìm thấy việc" };
    if (!ctx.access.canEdit) return { ok: false, code: "FORBIDDEN", message: "Bạn không có quyền sửa việc này" };
    if (steps().parent.has(parentTaskId)) return { ok: false, code: "INVALID", message: "Việc con không có việc con được" };
    const name = title.trim();
    if (!name) return { ok: false, code: "INVALID", message: "Cần tên việc con" };
    const [id] = await addStepsTo(ctx.task, [{ key: "new", title: name, kind: "SUBTASK", dueOffset: null, roleLabel: null }], ctx.access.user.id, ctx.projectStore);
    return { ok: true, data: { taskId: id, title: name, status: "TODO", assigneeId: ctx.task.assigneeId, plannedEndOn: null } };
  },
};

export const stageAMockApi: WorkloadStageAApi = {
  getProjectTimeline: ({ projectId, from, to }) => buildTimeline(projectId, from, to),
  previewTaskPlan: (patch) => previewOrSave(patch, false),
  saveTaskPlan: (patch) => previewOrSave(patch, true),

  async saveDependency(input: DependencyInput) {
    const projectId = await taskProjectId(input.successorId);
    if (!projectId || projectId !== (await taskProjectId(input.predecessorId))) {
      return { ok: false, code: "INVALID", message: "Stage A chỉ nối task trong cùng dự án" };
    }
    const ctx = await structureAccess(projectId);
    if (!ctx?.access.canEdit) return { ok: false, code: "FORBIDDEN", message: "Bạn không có quyền sửa phụ thuộc" };
    const deps = ctx.projectStore.dependencies;
    if (createsCycle(deps, input)) return { ok: false, code: "CYCLE", message: "Liên kết này tạo vòng lặp" };
    if (deps.some((d) => d.id !== input.id && d.predecessorId === input.predecessorId && d.successorId === input.successorId && d.type === input.type)) {
      return { ok: false, code: "INVALID", message: "Liên kết này đã có" };
    }
    if (input.id) {
      const existing = deps.find((d) => d.id === input.id);
      if (!existing) return { ok: false, code: "NOT_FOUND", message: "Không tìm thấy liên kết" };
      if (existing.version !== input.expectedVersion) return { ok: false, code: "STALE", message: "Liên kết vừa được cập nhật, hãy tải lại" };
      Object.assign(existing, { predecessorId: input.predecessorId, successorId: input.successorId, type: input.type, lagWorkingDays: input.lagWorkingDays, version: existing.version + 1 });
      return { ok: true, data: existing };
    }
    const created: DependencyDTO = { id: nextId("dep"), predecessorId: input.predecessorId, successorId: input.successorId, type: input.type, lagWorkingDays: input.lagWorkingDays, version: 1 };
    deps.push(created);
    return { ok: true, data: created };
  },

  async deleteDependency({ id, expectedVersion }) {
    const found = findProjectOf((p) => p.dependencies, id);
    if (!found) return { ok: false, code: "NOT_FOUND", message: "Không tìm thấy liên kết" };
    if (found.item.version !== expectedVersion) return { ok: false, code: "STALE", message: "Liên kết vừa được cập nhật" };
    found.projectStore.dependencies = found.projectStore.dependencies.filter((d) => d.id !== id);
    return { ok: true, data: null };
  },

  async saveGroup(input: GroupInput) {
    const ctx = await structureAccess(input.projectId);
    if (!ctx?.access.canEditStructure) return { ok: false, code: "FORBIDDEN", message: "Bạn không có quyền sửa cấu trúc" };
    const name = input.name.trim();
    if (!name) return { ok: false, code: "INVALID", message: "Cần tên nhóm" };
    await freezeSeededPlans(input.projectId, ctx.projectStore.groups);
    const groups = ctx.projectStore.groups;
    if (input.id) {
      const existing = groups.find((g) => g.id === input.id);
      if (!existing) return { ok: false, code: "NOT_FOUND", message: "Không tìm thấy nhóm" };
      if (existing.version !== input.expectedVersion) return { ok: false, code: "STALE", message: "Nhóm vừa được cập nhật" };
      Object.assign(existing, { name, kind: input.kind, parentId: input.parentId, version: existing.version + 1 });
      return { ok: true, data: existing };
    }
    const created: TimelineGroupDTO = { id: nextId("grp"), projectId: input.projectId, parentId: input.parentId, kind: input.kind, name, sortOrder: groups.length + 1, version: 1 };
    groups.push(created);
    return { ok: true, data: created };
  },

  async deleteGroup({ id, expectedVersion }) {
    const found = findProjectOf((p) => p.groups, id);
    if (!found) return { ok: false, code: "NOT_FOUND", message: "Không tìm thấy nhóm" };
    if (found.item.version !== expectedVersion) return { ok: false, code: "STALE", message: "Nhóm vừa được cập nhật" };
    await freezeSeededPlans(found.projectId, found.projectStore.groups);
    found.projectStore.groups = found.projectStore.groups
      .filter((g) => g.id !== id)
      .map((g) => (g.parentId === id ? { ...g, parentId: found.item.parentId } : g));
    for (const [taskId, plan] of store.plans) if (plan.groupId === id) store.plans.set(taskId, { ...plan, groupId: null });
    return { ok: true, data: null };
  },

  async saveMilestone(input: MilestoneInput) {
    const ctx = await structureAccess(input.projectId);
    if (!ctx?.access.canEditStructure) return { ok: false, code: "FORBIDDEN", message: "Bạn không có quyền sửa mốc" };
    if (!input.title.trim() || !isISODate(input.onDate)) return { ok: false, code: "INVALID", message: "Cần tên và ngày của mốc" };
    const milestones = ctx.projectStore.milestones;
    if (input.id) {
      const existing = milestones.find((m) => m.id === input.id);
      if (!existing) return { ok: false, code: "NOT_FOUND", message: "Không tìm thấy mốc" };
      if (existing.version !== input.expectedVersion) return { ok: false, code: "STALE", message: "Mốc vừa được cập nhật" };
      if (existing.isFixed && existing.onDate !== input.onDate && !input.reason?.trim()) {
        return { ok: false, code: "INVALID", message: "Đổi ngày mốc cố định cần lý do" };
      }
      Object.assign(existing, { title: input.title.trim(), onDate: input.onDate, isFixed: input.isFixed, isEventDay: input.isEventDay, version: existing.version + 1 });
      return { ok: true, data: existing };
    }
    const created: MilestoneDTO = { id: nextId("ms"), projectId: input.projectId, title: input.title.trim(), onDate: input.onDate, isFixed: input.isFixed, isEventDay: input.isEventDay, version: 1 };
    milestones.push(created);
    return { ok: true, data: created };
  },

  async deleteMilestone({ id, expectedVersion }) {
    const found = findProjectOf((p) => p.milestones, id);
    if (!found) return { ok: false, code: "NOT_FOUND", message: "Không tìm thấy mốc" };
    if (found.item.version !== expectedVersion) return { ok: false, code: "STALE", message: "Mốc vừa được cập nhật" };
    found.projectStore.milestones = found.projectStore.milestones.filter((m) => m.id !== id);
    found.projectStore.constraints = found.projectStore.constraints.filter((c) => c.milestoneId !== id);
    return { ok: true, data: null };
  },

  async saveCalendar(input: CalendarInput) {
    const ctx = await structureAccess(input.projectId);
    if (!ctx?.access.canEditCalendar) return { ok: false, code: "FORBIDDEN", message: "Chỉ Admin hoặc chủ dự án sửa lịch làm việc" };
    if (!input.weekdays.length || !isISODate(input.effectiveFrom)) return { ok: false, code: "INVALID", message: "Cần ít nhất một ngày làm việc" };
    const calendar: WorkCalendarDTO = { versionId: nextId("cal"), effectiveFrom: input.effectiveFrom, weekdays: [...input.weekdays].sort(), exceptions: input.exceptions };
    ctx.projectStore.calendar = calendar;
    return { ok: true, data: calendar };
  },

  getPortfolioOverview: overview,
  getCompanySchedule: schedule,
  ...templateApi,
  ...taskTemplateApi,
};
