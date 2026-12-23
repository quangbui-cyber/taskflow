import type { PrismaClient } from "@prisma/client";
import { buildPortfolioRows } from "./portfolio";
import { readCompanyTaskAssignments, readPortfolioSources } from "./sources";
import type { ActionResult, CompanyScheduleDTO, ISODate, PortfolioFilters, PortfolioOverviewDTO, PortfolioProgramDTO } from "./stageAContract";
import { countOpenTasksByPersonDay } from "./taskCounts";
import { addDays, diffDays, isISODate, rangeOverlaps } from "./timelineDates";
import { currentTimelineActor, type TimelineActor, type TimelineTx } from "./timelineAccess";

type QueryInput = Omit<PortfolioFilters, "asOf"> & { asOf: ISODate; search?: string };
const pageSize = 200;
const invalid = { ok: false, code: "INVALID", message: "Bộ lọc lịch dự án không hợp lệ" } as const;
const forbidden = { ok: false, code: "FORBIDDEN", message: "Bạn không có quyền xem lịch dự án" } as const;
const tooLarge = { ok: false, code: "UNAVAILABLE", message: "Dữ liệu lịch dự án vượt giới hạn xử lý" } as const;

function validInput(input: QueryInput) {
  return isISODate(input.asOf) && isISODate(input.from) && isISODate(input.to) &&
    input.from <= input.to && diffDays(input.from, input.to) <= 366 &&
    (input.status === undefined || ["ON_PROCESS", "PENDING", "ALL"].includes(input.status)) &&
    (input.focus === undefined || ["running", "overdue", "launch7", "unassigned"].includes(input.focus)) &&
    (input.includeForecast === undefined || typeof input.includeForecast === "boolean") &&
    [input.q, input.search, input.team].every((part) => part === undefined || (typeof part === "string" && part.length <= 120)) &&
    (input.cursor === undefined || /^[a-f0-9]{64}$/.test(input.cursor));
}

async function loadPrograms(tx: TimelineTx, actor: TimelineActor, input: QueryInput) {
  const current = await currentTimelineActor(tx, actor);
  if (!current) return forbidden;
  const sources = await readPortfolioSources(tx, current, input.status ?? "ON_PROCESS", input.includeForecast ?? false, input.asOf);
  if (!sources) return tooLarge;
  const q = (input.search ?? input.q ?? "").trim().toLocaleLowerCase("vi");
  const programs = buildPortfolioRows(sources, current, input.asOf)
    .filter(({ teamId, program }) => (!input.team || input.team === teamId) && (!q || program.name.toLocaleLowerCase("vi").includes(q)))
    .map(({ program }) => program)
    .sort((a, b) => a.name.localeCompare(b.name, "vi") || a.key.localeCompare(b.key));
  const teams = sources.teams.map(({ id, name }) => ({ id, label: name }));
  return { ok: true, data: { teams, programs } } as const;
}

function pagePrograms(programs: PortfolioProgramDTO[], cursor: string | undefined) {
  const start = cursor ? programs.findIndex(({ key }) => key === cursor) + 1 : 0;
  if (cursor && !start) return null;
  const rows = programs.slice(start, start + pageSize);
  const nextCursor = start + pageSize < programs.length ? rows[rows.length - 1].key : null;
  return { rows, nextCursor };
}

export async function queryPortfolio(db: PrismaClient, actor: TimelineActor, input: QueryInput): Promise<ActionResult<PortfolioOverviewDTO>> {
  if (!validInput(input)) return invalid;
  return db.$transaction(async (tx) => {
    const loaded = await loadPrograms(tx, actor, input);
    if (!loaded.ok) return loaded;
    const { teams, programs } = loaded.data;
    const goodUntil = addDays(input.asOf, 6);
    const running = programs.filter(({ status }) => status === "ON_PROCESS");
    const upcoming = programs
      .filter(({ eventDate, sourceKind }) => sourceKind === "PROJECT" && eventDate && eventDate >= input.asOf)
      .sort((a, b) => a.eventDate!.localeCompare(b.eventDate!));
    const launching = upcoming.filter(({ eventDate }) => eventDate! <= goodUntil);
    const overdue = programs.filter(({ overdueTasks }) => overdueTasks > 0);
    const unassigned = programs.filter(({ people, reasons, sourceKind }) =>
      sourceKind === "PROJECT" && (!people.length || reasons.some(({ kind }) => kind === "MISSING_ASSIGNEE")),
    );
    const totalReasons = (row: PortfolioProgramDTO) => row.reasons.reduce((total, reason) => total + reason.count, 0);
    const needsDecision = programs.filter(({ reasons }) => reasons.length > 0).sort((a, b) => totalReasons(b) - totalReasons(a));
    const focus = { running, overdue, launch7: launching, unassigned };
    const page = pagePrograms(input.focus ? focus[input.focus] : needsDecision, input.cursor);
    if (!page) return invalid;
    return { ok: true, data: {
      asOf: input.asOf, teams, focusList: page.rows, needsDecision: needsDecision.slice(0, pageSize),
      upcoming: upcoming.slice(0, 8), nextCursor: page.nextCursor,
      kpis: {
        running: running.length, overdueTasks: overdue.reduce((sum, row) => sum + row.overdueTasks, 0),
        launchingIn7Days: launching.length, missingAssignment: unassigned.length,
      },
    } };
  }, { isolationLevel: "RepeatableRead" });
}

export async function querySchedule(db: PrismaClient, actor: TimelineActor, input: QueryInput): Promise<ActionResult<CompanyScheduleDTO>> {
  if (!validInput(input)) return invalid;
  return db.$transaction(async (tx) => {
    const loaded = await loadPrograms(tx, actor, input);
    if (!loaded.ok) return loaded;
    const { teams, programs } = loaded.data;
    const { asOf, from, to } = input;
    const rows = programs.filter(({ workInterval, eventDate }) =>
      (workInterval && rangeOverlaps(workInterval.start, workInterval.end, from, to)) ||
      (eventDate && eventDate >= from && eventDate <= to),
    );
    const noDate = programs.filter(({ workInterval, eventDate }) => !workInterval && !eventDate);
    const page = pagePrograms([...rows, ...noDate], input.cursor);
    if (!page) return invalid;
    const assignments = await readCompanyTaskAssignments(tx, from, to, asOf);
    if (!assignments) return tooLarge;
    return { ok: true, data: {
      asOf, range: { from, to }, teams, nextCursor: page.nextCursor,
      rows: page.rows.filter(({ workInterval, eventDate }) => workInterval || eventDate),
      noDate: page.rows.filter(({ workInterval, eventDate }) => !workInterval && !eventDate),
      people: countOpenTasksByPersonDay(assignments, from, to, asOf),
    } };
  }, { isolationLevel: "RepeatableRead" });
}
