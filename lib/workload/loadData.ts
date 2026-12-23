import { projectTaskStepLoad, readTaskStepLoadEvents } from "./taskStepLoadHistory";
import { Prisma, type TaskPlanRevision } from "@prisma/client";
import type { EffectiveTaskDay, ResponsibilityDay, WorkloadPersonDay } from "./coverage";
import type { AllocationDay, CapacityDay } from "./engine";
import { isTaskPlanPatch } from "./drafts";
import { ensureOfficialPlanningSnapshot } from "./officialReadBoundary";
import { requireWorkloadPlanningActor } from "./access";
import { inWorkloadTransaction, type WorkloadWriteDb } from "./programMutation";
import { validateWorkloadPolicy } from "./settings";
import { taskExecutionPartyAt } from "./taskExecutionParty";
import { diffDays, eachDay, startOfMonth, todayVN } from "./timelineDates";
import type { WorkloadPolicyPayload, WorkloadTaskEffortOverride, WorkloadRole, WorkloadIntensity } from "./types";
import { workloadDate, workloadDay, workloadId, workloadInterval } from "./validation";
import { toWorkCalendar } from "./workCalendar";

const maxTasks = 2_000;
const maxRows = 20_000;
type Tx = Prisma.TransactionClient;
const maxDaysBuilt = 500_000;
type SnapshotParticipant = {
  userId: string;
  role: WorkloadRole;
  intensity: WorkloadIntensity;
  templateOverrideId: string | null;
  overrideReason: string | null;
  intervals: WorkloadTaskEffortOverride[];
};
type DaySpan = { startsOn: Date; endsOn: Date | null };

const asDay = (date: Date | null) => date === null ? null : workloadDay(date);
const contains = (row: DaySpan, date: Date) => row.startsOn <= date && (row.endsOn === null || date <= row.endsOn);
const jsonObject = (value: Prisma.JsonValue): value is Prisma.JsonObject =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function readSnapshotParticipants(value: Prisma.JsonValue): SnapshotParticipant[] {
  if (!Array.isArray(value) || !value.every(jsonObject)) return [];
  const withoutLink = value.map((row) => {
    const fields = { ...row };
    delete fields.participationId;
    return fields;
  });
  return isTaskPlanPatch({ participants: withoutLink }) ? value as unknown as SnapshotParticipant[] : [];
}

function selectApplied(revisions: readonly TaskPlanRevision[], date: Date) {
  return revisions.find((row) => row.status === "APPLIED" && row.validFrom && row.validFrom <= date &&
    (!row.validTo || row.validTo >= date));
}

function selectForecast(revisions: readonly TaskPlanRevision[], date: Date) {
  return revisions.find((row) => row.status === "APPROVED_FUTURE" && row.proposedFrom <= date);
}

function revisionSource(revision: TaskPlanRevision | undefined) {
  const base = revision?.baseRelevantSnapshot;
  if (!base || !jsonObject(base)) return null;
  if (workloadId(base.projectId)) return { kind: "PROJECT", sourceId: base.projectId } as const;
  if (workloadId(base.opportunityId)) return { kind: "OPPORTUNITY", sourceId: base.opportunityId } as const;
  return null;
}

type LoadRequest = { from: string; to: string; asOf: Date; programIds?: readonly string[];
  prepareOfficial?: boolean; previewTaskIds?: readonly string[]; previewUserIds?: readonly string[] };

/** Server-side accounting inputs. Keep these internal; company summary access does not confer native source access. */
export function loadCompanyWorkloadInputs(db: WorkloadWriteDb, session: { id: string }, input: LoadRequest) {
  if (!workloadInterval({ startsOn: input.from, endsOn: input.to }) || diffDays(input.from, input.to) >= 366 ||
    !Number.isFinite(input.asOf.getTime()) || [input.programIds, input.previewTaskIds, input.previewUserIds].some((ids) =>
      ids && (ids.length > maxTasks || !ids.every(workloadId)))) throw new Error("Invalid Workload date range or filter");
  return inWorkloadTransaction(db, (tx) => load(tx, session, input));
}

async function load(tx: Tx, session: { id: string }, input: LoadRequest) {
  const ready = await requireWorkloadPlanningActor(tx, session);
  if (!ready.ok) return ready;
  const { from, to, asOf } = input;
  const today = todayVN(asOf);
  const first = workloadDate(from);
  const last = workloadDate(to);
  const days = eachDay(from, to).map((on) => ({ on, date: workloadDate(on) }));
  const overlap = { startsOn: { lte: last }, endsOn: { gte: first } };
  const bindings = await tx.sourceBinding.findMany({
    where: { ...(input.programIds ? { programId: { in: [...input.programIds] } } : {}),
      effectiveFrom: { lte: last }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: first } }] },
    take: maxTasks + 1, orderBy: [{ effectiveFrom: "desc" }, { id: "asc" }],
  });
  if (bindings.length > maxTasks) throw new Error("Workload source scope is too large");
  const programIds = [...new Set(bindings.map(({ programId }) => programId))];
  const sourceIds = (kind: typeof bindings[number]["kind"]) => [...new Set(bindings
    .filter((row) => row.kind === kind).map(({ sourceId }) => sourceId))];
  const projectIds = sourceIds("PROJECT");
  const opportunityIds = sourceIds("OPPORTUNITY");
  const eventIds = sourceIds("EXPECTED_EVENT");
  const [programs, projects, opportunities, events, lockRows, policies, templates, calendars] = await Promise.all([
    tx.workloadProgram.findMany({
      where: { id: { in: programIds } },
      include: {
        participations: { include: { segments: { where: overlap }, sourceIntervals: { where: { startsOn: { lte: last } }, orderBy: { startsOn: "desc" } } } },
        scopes: { include: { tasks: true, responsibilities: { where: overlap } } },
      },
    }),
    tx.project.findMany({ where: { id: { in: projectIds } }, select: { id: true, type: true } }),
    tx.opportunity.findMany({ where: { id: { in: opportunityIds } }, select: { id: true, programTypeCode: true } }),
    tx.expectedEvent.findMany({ where: { id: { in: eventIds } }, select: { id: true, programTypeCode: true } }),
    tx.workloadPeriodLock.findMany({ where: { month: { gte: workloadDate(startOfMonth(from)), lte: last } },
      select: { month: true, openedAuditId: true, openedAudit: { select: { createdAt: true } } } }),
    tx.workloadPolicyVersion.findMany({ where: { effectiveFrom: { lte: last } }, take: maxRows + 1,
      orderBy: [{ effectiveFrom: "desc" }, { version: "desc" }] }),
    tx.effortTemplateVersion.findMany({ where: { startsOn: { lte: last }, OR: [{ endsOn: null }, { endsOn: { gte: first } }] },
      take: maxRows + 1 }),
    tx.workCalendarVersion.findMany({ where: { projectId: { in: projectIds }, effectiveFrom: { lte: last } },
      take: maxRows + 1, orderBy: [{ effectiveFrom: "desc" }, { version: "desc" }] }),
  ]);
  const linked = new Map<string, { scopeId: string; programId: string }[]>();
  for (const { scopes, id: programId } of programs) {
    for (const scope of scopes) {
      for (const { taskId, sourceSnapshot } of scope.tasks) {
        const retainedId = taskId ?? (jsonObject(sourceSnapshot) ? sourceSnapshot.taskId : null);
        if (!workloadId(retainedId)) continue;
        const links = linked.get(retainedId) ?? [];
        links.push({ scopeId: scope.id, programId });
        linked.set(retainedId, links);
      }
    }
  }

  // The live Task is used to discover IDs, including new tasks without a plan. All planning fields come from revisions.
  const live = await tx.task.findMany({ where: { OR: [
    { projectId: { in: projectIds } }, { opportunityId: { in: opportunityIds } }, { id: { in: [...linked.keys()] } },
  ] }, select: { id: true, projectId: true, opportunityId: true, parentTaskId: true, createdAt: true }, take: maxTasks + 1 });
  const matches = [
    ...(projectIds.length ? [Prisma.sql`"baseRelevantSnapshot"->>'projectId' IN (${Prisma.join(projectIds)})`] : []),
    ...(opportunityIds.length ? [Prisma.sql`"baseRelevantSnapshot"->>'opportunityId' IN (${Prisma.join(opportunityIds)})`] : []),
  ];
  const retained = matches.length ? await tx.$queryRaw<{ taskId: string }[]>(Prisma.sql`
    SELECT DISTINCT "taskId" FROM "TaskPlanRevision"
    WHERE ("status" = 'APPLIED' AND ("validTo" IS NULL OR "validTo" >= ${first})
      OR "status" = 'APPROVED_FUTURE' AND "proposedFrom" <= ${last})
      AND (${Prisma.join(matches, " OR ")})
    LIMIT ${maxTasks + 1}
  `) : [];
  const ids = [...new Set([...live.map(({ id }) => id), ...linked.keys(), ...retained.map(({ taskId }) => taskId)])].sort();
  if (ids.length > maxTasks || (ids.length + bindings.length) * days.length > maxDaysBuilt ||
    [policies, templates, calendars].some((rows) => rows.length > maxRows)) {
    throw new Error("Workload input scope is too large");
  }
  if (input.prepareOfficial !== false) await ensureOfficialPlanningSnapshot(tx, { taskIds: ids, asOf });
  const [revisions, transitions, priorParties, stepEvents] = await Promise.all([
    // Keep current and retained revisions in the same projection, including deleted steps.
    tx.taskPlanRevision.findMany({
      where: { taskId: { in: ids }, OR: [
        { status: "APPLIED", OR: [{ validTo: null }, { validTo: { gte: first } }] },
        { status: "APPROVED_FUTURE", proposedFrom: { lte: last } },
      ] }, take: maxRows + 1, orderBy: [{ validFrom: "desc" }, { proposedFrom: "desc" }, { id: "asc" }],
    }),
    tx.taskReviewTransition.findMany({ where: { taskId: { in: ids }, recordedAt: { lte: asOf } },
      select: { taskId: true, recordedAt: true, toStatus: true },
      take: maxRows + 1, orderBy: [{ recordedAt: "asc" }, { id: "asc" }] }),
    tx.taskPlanRevision.findMany({ where: { taskId: { in: ids }, status: "APPLIED", validFrom: { lt: first },
      executionParty: { not: null } }, distinct: ["taskId"],
      orderBy: [{ validFrom: "desc" }, { id: "asc" }],
      select: { taskId: true, executionParty: true, externalPartyName: true },
    }),
    readTaskStepLoadEvents(tx, ids),
  ]);
  if ([revisions, transitions].some((rows) => rows.length > maxRows)) throw new Error("Workload history is too large");

  const participantsByRevision = new Map(revisions.map((row) => [row.id, readSnapshotParticipants(row.participantsSnapshot)]));
  const userIds = new Set([...(input.previewUserIds ?? []), ...programs.flatMap(({ participations }) => participations.flatMap(({ userId }) => userId ? [userId] : []))]);
  for (const row of revisions) {
    const assignee = jsonObject(row.baseRelevantSnapshot) && row.baseRelevantSnapshot.assigneeId;
    if (workloadId(assignee)) userIds.add(assignee);
    for (const participant of participantsByRevision.get(row.id) ?? []) userIds.add(participant.userId);
  }
  if (userIds.size > maxRows) throw new Error("Workload people scope is too large");
  const [people, staffHistory, capacityOverrides] = await Promise.all([
    tx.user.findMany({ where: { OR: [{ id: { in: [...userIds] } },
      { workloadStaffLevels: { some: { startsOn: { lte: last }, OR: [{ endsOn: null }, { endsOn: { gte: first } }] } } }] },
      select: { id: true, createdAt: true, deletedAt: true, isActive: true }, take: maxRows + 1 }),
    tx.workloadStaffLevelHistory.findMany({ where: { startsOn: { lte: last },
      OR: [{ endsOn: null }, { endsOn: { gte: first } }] }, take: maxRows + 1 }),
    tx.workloadCapacityOverride.findMany({ where: { startsOn: { lte: last },
      OR: [{ endsOn: null }, { endsOn: { gte: first } }] }, take: maxRows + 1 }),
  ]);
  if ([people, staffHistory, capacityOverrides].some((rows) => rows.length > maxRows) ||
    people.length * days.length > maxDaysBuilt) throw new Error("Workload staff history is too large");

  const peopleById = new Map(people.map((row) => [row.id, row]));
  const staffByUser = Map.groupBy(staffHistory, ({ userId }) => userId);
  const overridesByUser = Map.groupBy(capacityOverrides, ({ userId }) => userId);
  const datesByUser = new Map(people.map((row) => [row.id, {
    createdOn: todayVN(row.createdAt), deletedOn: row.deletedAt ? todayVN(row.deletedAt) : null,
  }]));
  function activeOn(userId: string, on: string) {
    const limits = datesByUser.get(userId);
    return !!limits && limits.createdOn <= on && (!limits.deletedOn || limits.deletedOn > on) &&
      (on < today || peopleById.get(userId)?.isActive === true);
  }
  function hasStaffHistory(userId: string, on: string, date: Date) {
    return activeOn(userId, on) && !!staffByUser.get(userId)?.some((row) => contains(row, date));
  }
  const lockedAtByMonth = new Map(lockRows.map(({ month, openedAudit }) => [workloadDay(month), openedAudit.createdAt]));
  const policyByDay = new Map(days.map(({ on, date }) => {
    const lockedAt = lockedAtByMonth.get(startOfMonth(on));
    const row = policies.find(({ effectiveFrom, publishedAt }) => effectiveFrom <= date && (!lockedAt || publishedAt <= lockedAt));
    return [on, row && validateWorkloadPolicy(row.payload) ? row.payload : null] as [string, WorkloadPolicyPayload | null];
  }));
  const lockedMonths = new Set(lockedAtByMonth.keys());
  const stepLoad = projectTaskStepLoad(stepEvents, new Map(lockRows.map(({ month, openedAuditId }) =>
    [workloadDay(month), openedAuditId])));
  const priorPartyByTask = new Map(priorParties.map((row) => [row.taskId, row]));
  const programsById = new Map(programs.map((row) => [row.id, row]));
  const programsBySource = Map.groupBy(bindings, ({ kind, sourceId }) => kind + ":" + sourceId);
  const programTypes = new Map([
    ...projects.map(({ id, type }) => ["PROJECT:" + id, type] as const),
    ...opportunities.map(({ id, programTypeCode }) => ["OPPORTUNITY:" + id, programTypeCode] as const),
    ...events.map(({ id, programTypeCode }) => ["EXPECTED_EVENT:" + id, programTypeCode] as const),
  ]);
  const liveById = new Map(live.map((row) => [row.id, row]));
  const revisionsByTask = Map.groupBy(revisions, ({ taskId }) => taskId);
  const statusByTask = Map.groupBy(transitions.map((row) => ({ ...row, on: todayVN(row.recordedAt) })), ({ taskId }) => taskId);
  const calendarsByProject = Map.groupBy(calendars.map((row) => ({ row, calendar: toWorkCalendar(row) })), ({ row }) => row.projectId);
  const taskDays: EffectiveTaskDay[] = [];
  const previewIds = new Set(input.previewTaskIds);
  const previewTaskDays: (EffectiveTaskDay & { plannedStartOn: string | null; plannedEndOn: string | null;
    revisionId: string; assignee: WorkloadPersonDay | null })[] = [];
  const responsibilityDays: ResponsibilityDay[] = [];
  const allocationDays: AllocationDay[] = [];
  const capacityDays: CapacityDay[] = [];
  const forecastTaskDays: (EffectiveTaskDay & { label: "PLANNED_NOT_APPLIED"; revisionId: string })[] = [];
  const bindingDays = days.map(({ date }) => bindings.filter(({ effectiveFrom, effectiveTo }) =>
    effectiveFrom <= date && (!effectiveTo || effectiveTo >= date)));
  for (const [index, { on, date }] of days.entries()) {
    const policy = policyByDay.get(on) ?? null;
    const lockedAt = lockedAtByMonth.get(startOfMonth(on));
    const provisional = on === today && !lockedAt;
    const contexts = new Map<string, Pick<EffectiveTaskDay, "on" | "programId" | "phase" |
      "tier" | "programTypeCode" | "policy" | "provisional" | "lockedAt"> & { layer: AllocationDay["layer"] }>();
    const layerOrder = { CONFIRMED: 0, BIDDING: 1, FORECAST: 2 };
    for (const binding of [...bindingDays[index]].sort((a, b) => layerOrder[a.layer] - layerOrder[b.layer])) {
      const program = programsById.get(binding.programId);
      if (!program) continue;
      const key = binding.programId + ":" + binding.phase;
      if (!contexts.has(key)) contexts.set(key, {
        on, programId: program.id, phase: binding.phase, layer: binding.layer, policy, provisional, lockedAt, tier: program.tier,
        programTypeCode: programTypes.get(binding.kind + ":" + binding.sourceId) ?? null,
      });
    }
    const peopleForScope = new Map<string, WorkloadPersonDay>();
    const peopleForProgram = new Map<string, WorkloadPersonDay>();
    for (const context of contexts.values()) {
      const program = programsById.get(context.programId)!;
      for (const participant of program.participations) {
        if (participant.phase !== context.phase) continue;
        const segment = participant.segments.find((row) => contains(row, date));
        const person = {
          userId: participant.userId, hasStaffHistory: !!participant.userId && hasStaffHistory(participant.userId, on, date),
          role: segment?.sizingRole ?? null, intensity: segment?.intensity ?? null,
        };
        peopleForScope.set(participant.id, person);
        const interval = participant.sourceIntervals.find((row) => contains(row, date));
        if (segment || interval) {
          allocationDays.push({
            on, programId: program.id, participationId: participant.id, phase: context.phase, layer: context.layer,
            userId: participant.userId, assigneeKey: participant.assigneeKey, requiredLevel: participant.requiredLevel,
            role: person.role, intensity: person.intensity, tier: program.tier, policy,
            adjustmentFactor: segment?.adjustmentFactor.toNumber() ?? 1,
            source: interval?.source ?? (participant.sourceIntervals.some(({ startsOn }) => startsOn <= date) ? null : "TOTAL"),
          });
        }
        if (participant.userId) peopleForProgram.set(context.programId + ":" + context.phase + ":" + participant.userId, person);
      }
      for (const scope of program.scopes) {
        for (const row of scope.responsibilities) {
          const person = peopleForScope.get(row.participationId);
          if (person && contains(row, date)) responsibilityDays.push({ ...context, id: row.id, scopeId: scope.id, kind: row.kind, person });
        }
      }
    }
    for (const { id: userId } of people) {
      if (!activeOn(userId, on)) continue;
      const level = staffByUser.get(userId)?.find((row) => contains(row, date))?.level ?? null;
      const override = overridesByUser.get(userId)?.find((row) => contains(row, date));
      capacityDays.push({ on, userId, level, policy, ...(override ? { override: override.points?.toNumber() ?? null } : {}) });
    }
    for (const taskId of ids) {
      const native = liveById.get(taskId);
      if (!stepLoad.acceptsLoad(native ?? { id: taskId }, on)) continue;
      const history = revisionsByTask.get(taskId) ?? [];
      const official = selectApplied(history, date);
      const planned = on > today ? selectForecast(history, date) : undefined;
      const statusHistory = statusByTask.get(taskId) ?? [];
      const latestStatus = statusHistory.findLast((row) => row.on <= on && (!lockedAt || row.recordedAt <= lockedAt));
      const status = latestStatus?.toStatus ?? null;
      if (status === "CANCELLED") continue;

      function taskDay(row: TaskPlanRevision | undefined, includeOutsidePlan = false) {
        if (!row && (native && todayVN(native.createdAt) > on || on !== from && on !== today)) return null;
        const next = !row && history.findLast((item) => item.status === "APPLIED");
        const evidence = revisionSource(row ?? (next || undefined));
        const source = evidence ?? (!row && on >= today && native?.projectId
          ? { kind: "PROJECT", sourceId: native.projectId } : !row && on >= today && native?.opportunityId
            ? { kind: "OPPORTUNITY", sourceId: native.opportunityId } : null);
        const sourceKey = source ? source.kind + ":" + source.sourceId : null;
        const matches = sourceKey ? programsBySource.get(sourceKey)?.filter(({ effectiveFrom, effectiveTo }) =>
          effectiveFrom <= date && (!effectiveTo || effectiveTo >= date)) : undefined;
        if (matches && matches.length !== 1) return null;
        const binding = matches?.[0];
        const links = linked.get(taskId) ?? [];
        const linkedPrograms = new Set(links.map(({ programId }) => programId));
        const context = binding ? contexts.get(binding.programId + ":" + binding.phase) : linkedPrograms.size === 1
          ? [...contexts.values()].find((item) => item.programId === links[0].programId) : undefined;
        if (!context) return null;
        const start = asDay(row?.plannedStartOn ?? null);
        const end = asDay(row?.plannedEndOn ?? null);
        if (!includeOutsidePlan && start && end && (on < start || on > end)) return null;
        // One marker for an unplaced task in the requested range; responsibility days are evaluated independently.
        const effectiveFrom = asDay(row?.validFrom ?? row?.proposedFrom ?? null);
        if (!includeOutsidePlan && (!start || !end) && effectiveFrom && on !== (from > effectiveFrom ? from : effectiveFrom)) return null;
        const programTypeCode = sourceKey ? programTypes.get(sourceKey) ?? context.programTypeCode : context.programTypeCode;
        const calendar = source?.kind === "PROJECT" ? calendarsByProject.get(source.sourceId)
          ?.find(({ row }) => row.effectiveFrom <= date && (!lockedAt || row.publishedAt <= lockedAt))?.calendar ?? null : null;
        const assignee = row && jsonObject(row.baseRelevantSnapshot) ? row.baseRelevantSnapshot.assigneeId : null;
        const people = new Map<string, WorkloadPersonDay>();
        if (workloadId(assignee)) people.set(assignee, peopleForProgram.get(context.programId + ":" + context.phase + ":" + assignee)
          ?? { userId: assignee, role: null, intensity: null, hasStaffHistory: hasStaffHistory(assignee, on, date) });
        const implicit = workloadId(assignee) ? people.get(assignee) ?? null : null;
        for (const person of row ? participantsByRevision.get(row.id) ?? [] : []) {
          const interval = person.intervals.find(({ startsOn, endsOn }) => startsOn <= on && on <= endsOn);
          people.set(person.userId, {
            userId: person.userId, hasStaffHistory: hasStaffHistory(person.userId, on, date),
            role: person.role, intensity: interval?.intensity ?? person.intensity,
            ...(person.templateOverrideId ? { templateOverride: { templateId: person.templateOverrideId, reason: person.overrideReason } } : {}),
            ...(interval?.overrideRate != null && interval.reason?.trim() ? { overrideRate: interval.overrideRate } : {}),
          });
        }
        const party = row?.executionParty ? row : history.find((item) => item.status === "APPLIED" && item.executionParty &&
          item.validFrom && item.validFrom <= date);
        return {
          ...context, programTypeCode, taskId, scopeIds: links.filter(({ programId }) => programId === context.programId)
            .map(({ scopeId }) => scopeId),
          hasAppliedPlan: !!row, planned: !!start && !!end, workTypeCode: row?.workTypeCode ?? null,
          executionParty: taskExecutionPartyAt(party ?? priorPartyByTask.get(taskId) ?? null).executionParty, status, calendar, people: [...people.values()],
          plannedStartOn: start, plannedEndOn: end, assignee: implicit,
        };
      }
      const day = taskDay(official);
      if (day) taskDays.push(day);
      if (official && previewIds.has(taskId)) {
        const basis = day ?? taskDay(official, true);
        if (basis) previewTaskDays.push({ ...basis, revisionId: official.id });
      }
      if (planned) {
        const forecast = taskDay(planned);
        if (forecast) forecastTaskDays.push({ ...forecast, hasAppliedPlan: false, label: "PLANNED_NOT_APPLIED", revisionId: planned.id });
      }
    }
  }
  return {
    ok: true as const, days, asOf, bindings, programs, taskDays, responsibilityDays, forecastTaskDays, previewTaskDays,
    policyVersions: policies.map(({ id, version }) => ({ id, version })),
    policyByDay, lockedMonths, staffHistory, capacityOverrides, allocationDays, capacityDays,
    templates: templates.map((row) => ({ ...row, startsOn: workloadDay(row.startsOn), endsOn: asDay(row.endsOn),
      hoursPerWorkingDay: row.hoursPerWorkingDay?.toNumber() ?? null })),
  };
}

export type CompanyWorkloadInputs = Extract<Awaited<ReturnType<typeof loadCompanyWorkloadInputs>>, { ok: true }>;
