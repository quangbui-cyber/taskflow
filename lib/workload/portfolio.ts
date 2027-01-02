import { createHash } from "node:crypto";
import { evaluateMilestoneConstraints } from "./milestoneConstraints";
import { toWorkloadSourceSummary } from "./sourceSummary";
import type { PortfolioSources } from "./sources";
import type { DecisionReasonDTO, ISODate, PortfolioProgramDTO } from "./stageAContract";
import { planDays, summarizeOpenTasks } from "./taskCounts";
import { isoToDateVN, pickEventDate } from "./timelineDates";

type ProjectRow = PortfolioSources["projects"][number];
type Team = { id: string; name: string } | null;
export type PortfolioRow = { teamId: string | null; program: PortfolioProgramDTO };
const keyFor = (kind: string, id: string) => createHash("sha256").update(`workload:${kind}:${id}`).digest("hex");
const dueDay = (value: Date | null | undefined) => value ? isoToDateVN(value.toISOString()) : null;
const dateOnly = (value: Date) => value.toISOString().slice(0, 10);

function projectRow(project: ProjectRow, key: string, canOpen: boolean, asOf: ISODate, uncertain: boolean): PortfolioRow {
  const team = project.responsibleTeam ?? project.account?.team ?? null;
  const counts = summarizeOpenTasks(project.tasks, asOf);
  const days = project.tasks.map(planDays).filter((day) => day !== null);
  const executionStart = dueDay(project.executionStartAt);
  const executionEnd = dueDay(project.executionEndAt) ?? executionStart;
  const starts = [...days.map(({ start }) => start), ...(executionStart ? [executionStart] : [])];
  const ends = [...days.map(({ end }) => end), ...(executionEnd ? [executionEnd] : [])];
  const start = starts.sort()[0];
  const end = ends.sort().at(-1);
  const milestones = canOpen ? project.milestones.map(({ onDate, title, isFixed, isEventDay }) => ({
    onDate: dateOnly(onDate), title, isFixed, isEventDay,
  })) : [];
  const eventDate = pickEventDate(asOf, milestones.filter((milestone) => milestone.isEventDay).map(({ onDate }) => onDate)) ?? executionStart;
  const people = project.members
    .filter(({ user }) => user.isActive && !user.deletedAt)
    .map(({ user }) => ({ userId: user.id, name: user.name, avatarUrl: user.avatarUrl, roleLabel: null }));
  let fixedConflicts = 0;
  if (canOpen) {
    const tasksById = new Map(project.tasks.map((task) => [task.id, task]));
    for (const milestone of project.milestones) {
      if (!milestone.isFixed) continue;
      for (const constraint of milestone.taskConstraints) {
        const task = tasksById.get(constraint.taskId);
        if (!task) continue;
        const plan = planDays(task);
        const conflicts = evaluateMilestoneConstraints(
          { taskId: task.id, plannedStartOn: plan?.start ?? null, plannedEndOn: plan?.end ?? null },
          { id: milestone.id, isFixed: true, onDate: dateOnly(milestone.onDate) },
          [constraint],
        );
        fixedConflicts += conflicts.filter(({ kind }) => kind === "FIXED_MILESTONE").length;
      }
    }
  }
  const reasons: DecisionReasonDTO[] = [
    { kind: "MISSING_PLAN", count: counts.unplanned },
    { kind: "MISSING_ASSIGNEE", count: counts.unassigned },
    { kind: "DEADLINE_CONFLICT", count: counts.deadlineConflicts },
    { kind: "FIXED_MILESTONE", count: fixedConflicts },
    { kind: "UNRECONCILED", count: uncertain ? 1 : 0 },
  ];
  return {
    teamId: team?.id ?? null,
    program: {
      key, name: project.name, status: project.status, sourceKind: project.status === "BIDDING" ? "BIDDING" : "PROJECT",
      teamLabel: team?.name ?? null, workInterval: start && end && start <= end ? { start, end } : null,
      eventDate, milestones, people, openTasks: counts.open, overdueTasks: counts.overdue, unplannedTasks: counts.unplanned,
      sourceHref: canOpen ? `/projects/${encodeURIComponent(project.id)}?view=gantt` : null,
      reasons: reasons.filter(({ count }) => count > 0),
    },
  };
}

function crmRow(
  item: { id: string; name: string; team: Team; canOpen: boolean },
  expected: { date: Date | null; precision: string } | null,
  linkedProject: { executionStartAt: Date | null; executionEndAt: Date | null } | null,
  kind: "OPPORTUNITY" | "EXPECTED_EVENT",
  sourceKind: "BIDDING" | "FORECAST",
): PortfolioRow {
  const key = keyFor(kind, item.id);
  const preferred = expected?.precision === "DAY" && expected.date ? dateOnly(expected.date) : null;
  const start = dueDay(linkedProject?.executionStartAt);
  const end = dueDay(linkedProject?.executionEndAt) ?? start;
  const safe = toWorkloadSourceSummary({
    programId: key, label: item.name, clientName: null, teamId: item.team?.id ?? null,
    source: kind === "OPPORTUNITY" ? { kind, opportunityId: item.id } : { kind, expectedEventId: item.id },
  }, { canOpenProject: false, canAccessCrm: item.canOpen });
  return {
    teamId: safe.teamId,
    program: {
      key, name: safe.label, status: sourceKind, sourceKind, teamLabel: item.team?.name ?? null,
      workInterval: start && end && start <= end ? { start, end } : null, eventDate: preferred ?? start,
      milestones: [], people: [], openTasks: 0, overdueTasks: 0, unplannedTasks: 0, sourceHref: safe.href,
      reasons: linkedProject ? [] : [{ kind: "UNRECONCILED", count: 1 }],
    },
  };
}

export function buildPortfolioRows(sources: PortfolioSources, actor: { id: string; role: string }, asOf: ISODate): PortfolioRow[] {
  const canonical = new Map<string, PortfolioRow>();
  const opportunitiesByProject = new Map<string, PortfolioSources["opportunities"][number]>();
  const legacyOpportunityIds = new Map(sources.legacyLinks.map((item) => [item.legacyProjectId, item.id]));
  for (const opportunity of sources.opportunities) {
    if (opportunity.legacyProjectId) opportunitiesByProject.set(opportunity.legacyProjectId, opportunity);
    if (opportunity.project) opportunitiesByProject.set(opportunity.project.id, opportunity);
  }
  for (const project of sources.projects) {
    const opportunity = opportunitiesByProject.get(project.id);
    const bidding = project.status === "BIDDING";
    const pilot = opportunity?.team && sources.pilotTeamIds.includes(opportunity.team.id);
    if (bidding && (sources.source === "OPPORTUNITY" || pilot || (opportunity?.project && opportunity.project.status !== "BIDDING"))) continue;
    const opportunityId = project.sourceOpportunityId ?? legacyOpportunityIds.get(project.id) ?? opportunity?.id;
    const key = opportunityId ? keyFor("OPPORTUNITY", opportunityId) : keyFor("PROJECT", project.id);
    const current = canonical.get(key);
    if (current && (bidding || (current.program.sourceKind === "PROJECT" && !project.sourceOpportunityId))) continue;
    const canOpen = actor.role === "ADMIN" || project.members.some(({ userId }) => userId === actor.id);
    canonical.set(key, projectRow(project, key, canOpen, asOf, bidding && !opportunityId));
  }
  for (const opportunity of sources.opportunities) {
    if (opportunity.project && opportunity.project.status !== "BIDDING") continue;
    const row = crmRow(opportunity, opportunity.expectedEvent, opportunity.project, "OPPORTUNITY", opportunity.stage === "BIDDING" ? "BIDDING" : "FORECAST");
    if (!canonical.has(row.program.key)) canonical.set(row.program.key, row);
  }
  for (const event of sources.expectedEvents) {
    const row = crmRow(event, event, null, "EXPECTED_EVENT", "FORECAST");
    canonical.set(row.program.key, row);
  }
  return [...canonical.values()];
}
