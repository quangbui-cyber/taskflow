import type { PrismaClient } from "@prisma/client";
import { assertOwnerAccess } from "../taskAccess";
import { requireWorkloadPlanningActor } from "./access";
import { calculateWorkload, summarizeWorkload, type WorkloadResult } from "./engine";
import { loadCompanyWorkloadInputs } from "./loadData";
import { ensureOfficialPlanningSnapshot } from "./officialReadBoundary";
import { workloadCan } from "./policy";
import { workloadScopeTaskState } from "./scopes";
import { addDays, endOfMonth, isISODate, startOfMonth, todayVN } from "./timelineDates";
import { workloadDate, workloadDay, workloadFailure, workloadId } from "./validation";

export function balancePeriod(month: string, asOf: Date) {
  const start = month + "-01";
  const from = isISODate(start) && month.length === 7 ? start : startOfMonth(todayVN(asOf));
  return { from, to: endOfMonth(from), asOf };
}

export function loadCompanyPersonTotals(result: WorkloadResult, userIds: readonly string[]) {
  const daily = Map.groupBy(result.daily.filter((row) => row.userId), (row) => row.userId);
  const capacities = Map.groupBy(result.capacities, (row) => row.userId);
  return userIds.map((userId) => ({
    userId,
    periods: summarizeWorkload({ ...result, daily: daily.get(userId) ?? [], capacities: capacities.get(userId) ?? [] }, "month"),
  }));
}

export async function queryBalanceProjects(
  db: PrismaClient,
  session: { id: string },
  input: { month: string; asOf: Date; team?: string; q?: string; includeForecast?: boolean },
) {
  if (!Number.isFinite(input.asOf.getTime()) || (input.team && !workloadId(input.team)) ||
    (input.q && input.q.length > 120)) return workloadFailure.INVALID;
  const ready = await requireWorkloadPlanningActor(db, session);
  if (!ready.ok) return ready;

  const period = balancePeriod(input.month, input.asOf);
  const asOf = todayVN(input.asOf);
  const due = await db.taskPlanRevision.findMany({
    where: { status: "APPROVED_FUTURE", proposedFrom: { lte: workloadDate(asOf) } },
    select: { taskId: true }, distinct: ["taskId"], orderBy: { taskId: "asc" }, take: 2_001,
  });
  await ensureOfficialPlanningSnapshot(db, { taskIds: due.map(({ taskId }) => taskId), asOf: input.asOf });

  return db.$transaction(async (tx) => {
    const current = await requireWorkloadPlanningActor(tx, session);
    if (!current.ok) return current;
    const data = await loadCompanyWorkloadInputs(tx, session, period);
    if (!data.ok) return data;
    const company = calculateWorkload(data);
    const { actor } = current;
    const user = await tx.user.findUniqueOrThrow({ where: { id: actor.id } });
    const bindingsByProgram = Map.groupBy(data.bindings, (row) => row.programId);
    const ownRows = Map.groupBy(company.daily, (row) => row.programId);
    const allUsers = [...new Set(company.capacities.map(({ userId }) => userId))];
    const programs = data.programs.filter(({ teamId }) => !input.team || input.team === teamId);
    const projectIds = data.bindings.filter(({ kind }) => kind === "PROJECT").map(({ sourceId }) => sourceId);
    const editableIds = programs.filter(({ id, teamId }) => workloadCan(true, actor, "ASSIGN", {
      programId: id, teamId, assigneeUserId: null,
    })).map(({ id }) => id);
    const taskIds = programs.flatMap(({ scopes }) => scopes.flatMap(({ tasks }) => tasks.flatMap(({ taskId }) => taskId ? [taskId] : [])));
    const [projects, people, teams, tasks, signals, editSegments, editResponsibilities] = await Promise.all([
      tx.project.findMany({
        where: { id: { in: projectIds } },
        select: { id: true, name: true, status: true,
          milestones: { where: { onDate: { gte: workloadDate(asOf), lte: workloadDate(addDays(asOf, 28)) } },
            orderBy: [{ onDate: "asc" }, { id: "asc" }], take: 5, select: { title: true, onDate: true } },
        },
      }),
      tx.user.findMany({
        where: { deletedAt: null, OR: [{ id: { in: allUsers } }, { isActive: true }] },
        select: { id: true, name: true, isActive: true }, orderBy: [{ name: "asc" }, { id: "asc" }],
      }),
      tx.salesTeam.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
      tx.task.findMany({ where: { id: { in: taskIds } }, select: { id: true, status: true } }),
      tx.supportSignal.findMany({ where: { programId: { in: programs.map(({ id }) => id) } },
        take: 500, orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        select: { programId: true, authorId: true, reason: true, createdAt: true },
      }),
      tx.participationSegment.findMany({
        where: { participation: { OR: [{ programId: { in: editableIds } }, { userId: actor.id }] }, endsOn: { gte: workloadDate(asOf) } },
        orderBy: [{ startsOn: "asc" }, { id: "asc" }], take: 20_001,
      }),
      tx.scopeResponsibility.findMany({
        where: { scope: { programId: { in: editableIds } }, endsOn: { gte: workloadDate(asOf) } },
        orderBy: [{ startsOn: "asc" }, { id: "asc" }], take: 20_001,
      }),
    ]);
    if (editSegments.length > 20_000 || editResponsibilities.length > 20_000) throw new Error("Balance editor scope is too large");
    const editableSegments = Map.groupBy(editSegments, ({ participationId }) => participationId);
    const editableResponsibilities = Map.groupBy(editResponsibilities, ({ scopeId }) => scopeId);
    const projectById = new Map(projects.map((row) => [row.id, row]));
    const personById = new Map(people.map((row) => [row.id, row.name]));
    const teamById = new Map(teams.map((row) => [row.id, row.name]));
    const taskStatus = new Map(tasks.map((row) => [row.id, row.status]));
    const signalsByProgram = Map.groupBy(signals, (row) => row.programId);
    const entries = programs.flatMap((program) => {
      const bindings = bindingsByProgram.get(program.id) ?? [];
      const visible = bindings.filter(({ layer }) => layer !== "FORECAST" || input.includeForecast);
      if (!visible.length) return [];
      const project = visible.map(({ sourceId }) => projectById.get(sourceId)).find(Boolean);
      if (project && ["DONE", "CANCEL", "FAIL"].includes(project.status)) return [];
      const title = project?.name ?? (visible.some(({ layer }) => layer === "FORECAST") ? "Triển khai dự kiến" : "Đấu thầu");
      if (input.q && !title.toLocaleLowerCase("vi").includes(input.q.trim().toLocaleLowerCase("vi"))) return [];
      return [{ program, project, title, phases: [...new Set(visible.map(({ phase }) => phase))] }];
    }).sort((a, b) => a.title.localeCompare(b.title, "vi") || a.program.id.localeCompare(b.program.id));

    const rows = await Promise.all(entries.map(async ({ program, project, title, phases }) => {
      const resource = { programId: program.id, teamId: program.teamId, assigneeUserId: null };
      const canAssign = workloadCan(true, actor, "ASSIGN", resource);
      const canScope = workloadCan(true, actor, "MANAGE_SCOPE", resource);
      const source = project ? { kind: "PROJECT" as const, id: project.id } : null;
      const canViewSource = source ? "ok" in await assertOwnerAccess(tx, user, source, "VIEW") : false;
      const scopes = program.scopes.map((scope) => ({
        id: scope.id, version: scope.version, title: scope.title,
        taskCount: scope.tasks.length,
        state: workloadScopeTaskState(scope.tasks.map(({ taskId }) => ({ status: taskId ? taskStatus.get(taskId) ?? null : null }))),
        editResponsibilities: (editableResponsibilities.get(scope.id) ?? []).map((row) => ({
          participationId: row.participationId, kind: row.kind, description: row.description,
          startsOn: workloadDay(row.startsOn), endsOn: workloadDay(row.endsOn),
        })),
        responsibilities: scope.responsibilities.map((row) => ({
          id: row.id, participationId: row.participationId, kind: row.kind,
          startsOn: workloadDay(row.startsOn), endsOn: workloadDay(row.endsOn),
        })),
      }));
      return {
        id: program.id, title, version: program.version, team: program.teamId ? teamById.get(program.teamId) ?? null : null,
        href: canViewSource ? "/projects/" + project?.id : null,
        canAssign, canScope, scopes, phases, actorId: actor.id,
        milestones: canViewSource ? (project?.milestones.map(({ title: label, onDate }) => ({ label, on: workloadDay(onDate) })) ?? []) : [],
        people: program.participations.filter(({ phase }) => phases.includes(phase)).map((p) => ({
          id: p.id, version: p.version, phase: p.phase,
          userId: p.userId, name: p.userId ? personById.get(p.userId) ?? "Nhân sự" : "Chưa bố trí",
          requiredLevel: p.requiredLevel,
          editSegments: (editableSegments.get(p.id) ?? []).map(balanceSegment),
          segments: p.segments.map(balanceSegment),
        })),
        signals: (signalsByProgram.get(program.id) ?? []).slice(0, 3).map(({ authorId, reason, createdAt }) => ({
          reason, name: personById.get(authorId) ?? "Nhân sự", on: todayVN(createdAt),
        })),
        totals: summarizeWorkload({ ...company, daily: (ownRows.get(program.id) ?? [])
          .filter(({ layer }) => layer !== "FORECAST" || input.includeForecast), capacities: [] }, "month"),
      };
    }));
    const shownUsers = [...new Set(rows.flatMap(({ people: list }) => list.flatMap(({ userId }) => userId ? [userId] : [])))];
    return { ok: true as const, value: {
      rows, from: period.from, to: period.to, asOf, teams,
      assignable: rows.some(({ canAssign }) => canAssign) ? people.filter(({ isActive }) => isActive).map(({ id, name }) => ({ id, name })) : [],
      personal: loadCompanyPersonTotals(company, shownUsers).map((row) => ({ ...row, name: personById.get(row.userId) ?? "Nhân sự" })),
    } };
  }, { isolationLevel: "RepeatableRead", timeout: 30_000 });
}

function balanceSegment(segment: import("@prisma/client").ParticipationSegment) {
  return {
    startsOn: workloadDay(segment.startsOn), endsOn: workloadDay(segment.endsOn),
    sizingRole: segment.sizingRole, intensity: segment.intensity,
    adjustmentFactor: segment.adjustmentFactor.toNumber(), adjustmentReason: segment.adjustmentReason,
  };
}

export type BalanceData = Extract<Awaited<ReturnType<typeof queryBalanceProjects>>, { ok: true }>["value"];
export type BalanceProject = BalanceData["rows"][number];
