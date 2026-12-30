import assert from "node:assert/strict";
import test from "node:test";
import { buildPortfolioRows } from "../lib/workload/portfolio";
import type { PortfolioSources } from "../lib/workload/sources";
import { countOpenTasksByPersonDay, summarizeOpenTasks, type ScheduledTask } from "../lib/workload/taskCounts";

test("counts distinct open tasks per assignee and inclusive day, with an undated bucket", () => {
  const assignee = { id: "member", name: "Member", avatarUrl: null };
  const task: ScheduledTask = {
    id: "setup", status: "IN_PROGRESS", assigneeId: assignee.id, assignee,
    plannedStartOn: new Date("2026-11-18"), plannedEndOn: new Date("2026-11-20"),
    dueDate: new Date("2026-11-19T16:00:00Z"),
  };
  const unplanned = { ...task, id: "follow-up", plannedStartOn: null, plannedEndOn: null };
  const missingAssignee = { ...task, id: "crew", assigneeId: null, assignee: null, dueDate: new Date("2026-11-19T17:00:00Z") };
  const inputs = [task, unplanned, missingAssignee, { ...task, id: "done", status: "DONE" }, { ...task, id: "cancelled", status: "CANCELLED" }];
  assert.deepEqual(summarizeOpenTasks(inputs, "2026-11-20"), {
    open: 3, overdue: 2, unplanned: 1, unassigned: 1, deadlineConflicts: 1,
  });
  const [person] = countOpenTasksByPersonDay([...inputs, { ...task }], "2026-11-18", "2026-11-20");
  assert.deepEqual(person.counts, [
    { date: "2026-11-18", count: 1 }, { date: "2026-11-19", count: 1 }, { date: "2026-11-20", count: 1 },
  ]);
  assert.equal(person.unplanned, 1);
  assert.deepEqual(countOpenTasksByPersonDay(inputs, "2026-11-19", "2026-11-19")[0].counts, [{ date: "2026-11-19", count: 1 }]);
});

test("the official source selects one bidding alias and retains a stable opaque key", () => {
  const project = {
    id: "old-deal", name: "Legacy project", status: "BIDDING", sourceOpportunityId: null,
    executionStartAt: new Date("2026-11-20"), executionEndAt: null,
    responsibleTeam: null, account: null, tasks: [], members: [], milestones: [],
  };
  const team = { id: "team", name: "Team" };
  const opportunity = {
    id: "current-opportunity", name: "Private CRM name", stage: "BIDDING", expectedEvent: null, team,
    project, legacyProjectId: project.id, canOpen: false,
  };
  const sources: PortfolioSources = {
    projects: [project], opportunities: [opportunity], expectedEvents: [], legacyLinks: [{ legacyProjectId: project.id, id: opportunity.id }],
    teams: [team], pilotTeamIds: [], source: "PROJECT",
  };
  const actor = { id: "regular", role: "MEMBER" };
  const legacy = buildPortfolioRows(sources, actor, "2026-11-19");
  const official = buildPortfolioRows({ ...sources, source: "OPPORTUNITY" }, actor, "2026-11-19");
  assert.equal(legacy.length, 1);
  assert.equal(official.length, 1);
  assert.equal(legacy[0].program.key, official[0].program.key);
  assert.equal(legacy[0].program.name, project.name);
  assert.equal(official[0].program.name, "Chương trình CRM");
  assert.equal(official[0].program.sourceHref, null);
  const pilot = buildPortfolioRows({ ...sources, pilotTeamIds: [team.id] }, actor, "2026-11-19");
  assert.deepEqual(pilot, official);
  const actual = { ...project, status: "ON_PROCESS" };
  const merged = buildPortfolioRows({ ...sources, projects: [actual], opportunities: [{ ...opportunity, project: actual }] }, actor, "2026-11-19");
  assert.equal(merged.length, 1);
  assert.equal(merged[0].program.sourceKind, "PROJECT");
  assert.equal(merged[0].program.key, official[0].program.key);
});
