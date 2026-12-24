import { readOpenTaskShells } from "./taskStepLoadHistory";
import { todayVN } from "./timelineDates";
import type { Prisma } from "@prisma/client";
import { crmEnabledForUser } from "../crm/access";
import { loadCrmActorFrom } from "../crm/actor";
import { resolveOfficialSource } from "../crm/officialReport";
import { crmCan } from "../crm/policy";
import { crmEnabled } from "../features";
import { OPEN_TASK_STATUS_FILTER } from "../types";
import type { PortfolioStatusFilter } from "./stageAContract";
import type { TimelineTx } from "./timelineAccess";

type ShellCountTask = { id: string };
type ShellCountHistory = Awaited<ReturnType<typeof readOpenTaskShells>>;

function withOpenTaskShell<T extends ShellCountTask>(task: T, history: ShellCountHistory): T & {
  isShellAt?: (day: string) => boolean;
} {
  return { ...task, isShellAt: (day) => history.isShellAt(task.id, day) };
}
const sourceLimit = 2_000;
const taskLimit = 10_000;
const teamSelect = { id: true, name: true } as const;
const personSelect = { id: true, name: true, avatarUrl: true, isActive: true, deletedAt: true } as const;
const taskSelect = {
  id: true, status: true, assigneeId: true, plannedStartOn: true, plannedEndOn: true, dueDate: true,
} as const;
const clientScope = {
  responsibleTeam: { select: teamSelect },
  picAccount: { select: { userId: true, team: { select: teamSelect } } },
} as const;

const projectSelect = {
  id: true, name: true, status: true, sourceOpportunityId: true, executionStartAt: true, executionEndAt: true,
  responsibleTeam: { select: teamSelect },
  account: { select: { team: { select: teamSelect } } },
  members: { select: { userId: true, user: { select: personSelect } } },
  tasks: { where: { status: OPEN_TASK_STATUS_FILTER }, select: taskSelect, take: taskLimit + 1 },
  milestones: { select: { id: true, title: true, onDate: true, isFixed: true, isEventDay: true, taskConstraints: true }, take: sourceLimit + 1 },
} as const satisfies Prisma.ProjectSelect;

const opportunitySelect = {
  id: true, name: true, stage: true, legacyProjectId: true,
  project: { select: { id: true, status: true, executionStartAt: true, executionEndAt: true } },
  responsibleTeam: { select: teamSelect },
  picAccount: { select: { userId: true, team: { select: teamSelect } } },
  client: { select: clientScope },
  expectedEvent: { select: { date: true, precision: true } },
} as const satisfies Prisma.OpportunitySelect;

const expectedEventSelect = {
  id: true, date: true, precision: true,
  client: { select: clientScope },
  programType: { select: { label: true } },
} as const satisfies Prisma.ExpectedEventSelect;

export async function readPortfolioSources(
  db: TimelineTx, user: { id: string; role: string }, status: PortfolioStatusFilter, includeForecast: boolean, asOf = todayVN(),
) {
  const statuses = status === "ALL" ? ["ON_PROCESS", "PENDING"] : [status];
  if (includeForecast) statuses.push("BIDDING");
  const orderBy = { id: "asc" } as const;
  const [projects, opportunities, expectedEvents, teams, { source, setting }, allowedCrm] = await Promise.all([
    db.project.findMany({ where: { status: { in: statuses } }, select: projectSelect, orderBy, take: sourceLimit + 1 }),
    includeForecast ? db.opportunity.findMany({
      where: { outcome: null }, select: opportunitySelect, orderBy, take: sourceLimit + 1,
    }) : [],
    includeForecast ? db.expectedEvent.findMany({
      where: { status: "ACTIVE", opportunity: { is: null } }, select: expectedEventSelect, orderBy, take: sourceLimit + 1,
    }) : [],
    db.salesTeam.findMany({ select: teamSelect, orderBy: { name: "asc" } }),
    resolveOfficialSource(db, crmEnabled()),
    includeForecast && crmEnabledForUser(db, user),
  ]);
  if ([projects, opportunities, expectedEvents].some((rows) => rows.length > sourceLimit)) return null;
  if (projects.some(({ tasks, milestones }) => tasks.length > taskLimit || milestones.length > sourceLimit)) return null;

  const legacyIds = opportunities.flatMap(({ legacyProjectId }) => legacyProjectId ? [legacyProjectId] : []);
  const [legacyProjects, legacyLinks, crmActor] = await Promise.all([
    legacyIds.length ? db.project.findMany({
      where: { id: { in: legacyIds } }, select: { id: true, status: true, executionStartAt: true, executionEndAt: true },
    }) : [],
    projects.length ? db.opportunity.findMany({
      where: { legacyProjectId: { in: projects.map(({ id }) => id) } },
      select: { id: true, legacyProjectId: true },
    }) : [],
    allowedCrm ? loadCrmActorFrom(db, user) : null,
  ]);
  const legacyById = new Map(legacyProjects.map((project) => [project.id, project]));
  const opportunitySources = opportunities.map((item) => {
    const team = item.responsibleTeam ?? item.picAccount?.team ?? item.client.responsibleTeam ?? item.client.picAccount?.team ?? null;
    return {
      id: item.id, name: item.name, stage: item.stage, expectedEvent: item.expectedEvent, team,
      project: item.project ?? (item.legacyProjectId ? legacyById.get(item.legacyProjectId) : undefined) ?? null,
      legacyProjectId: item.legacyProjectId,
      canOpen: crmActor !== null && crmCan(crmActor, "VIEW", {
        kind: "OPPORTUNITY", picUserId: item.picAccount?.userId ?? null, teamId: team?.id ?? null, closed: false,
      }),
    };
  });
  const eventSources = expectedEvents.map((item) => {
    const team = item.client.responsibleTeam ?? item.client.picAccount?.team ?? null;
    return {
      id: item.id, name: item.programType.label, date: item.date, precision: item.precision, team,
      canOpen: crmActor !== null && crmCan(crmActor, "VIEW", {
        kind: "CLIENT", picUserId: item.client.picAccount?.userId ?? null, teamId: team?.id ?? null,
      }),
    };
  });
  const history = await readOpenTaskShells(db, projects.flatMap(({ tasks }) => tasks.map(({ id }) => id)), asOf, asOf);
  const projectsWithShells = projects.map((project) => ({
    ...project, tasks: project.tasks.map((task) => withOpenTaskShell(task, history)),
  }));
  return { projects: projectsWithShells, opportunities: opportunitySources, expectedEvents: eventSources, legacyLinks, teams, source, pilotTeamIds: setting?.pilotTeamIds ?? [] };
}

export type PortfolioSources = NonNullable<Awaited<ReturnType<typeof readPortfolioSources>>>;

export async function readCompanyTaskAssignments(db: TimelineTx, from: string, to: string, asOf = todayVN()) {
  const tasks = await db.task.findMany({
    where: {
      projectId: { not: null },
      status: OPEN_TASK_STATUS_FILTER,
      assignee: { is: { isActive: true, deletedAt: null } },
      OR: [
        { plannedStartOn: null },
        { plannedEndOn: null },
        { plannedStartOn: { lte: new Date(to) }, plannedEndOn: { gte: new Date(from) } },
      ],
    },
    select: { ...taskSelect, assignee: { select: { id: true, name: true, avatarUrl: true } } },
    orderBy: { id: "asc" },
    take: taskLimit + 1,
  });
  if (tasks.length > taskLimit) return null;
  const history = await readOpenTaskShells(db, tasks.map(({ id }) => id), asOf < from ? asOf : from, asOf > to ? asOf : to);
  return tasks.map((task) => withOpenTaskShell(task, history));
}
