import { createHash } from "node:crypto";
import { Prisma, type ScenarioCapacityKind } from "@prisma/client";
import { requireWorkloadPlanningActor } from "./access";
import { calendarDaysInMonth } from "./calendar";
import { workloadCan, type WorkloadActor } from "./policy";
import { inWorkloadTransaction, type WorkloadWriteDb } from "./programMutation";
import { getPublishedWorkloadPolicy, lockWorkloadSettingsTx, setCapacityOverride } from "./settings";
import { diffDays, isISODate } from "./timelineDates";
import { WORKLOAD_JOB_LEVELS, type WorkloadJobLevel } from "./types";
import { workloadDate, workloadDay, workloadFailure, workloadId, workloadVersion } from "./validation";

type Session = { id: string };
type Tx = Prisma.TransactionClient;
type Stamp = { expectedVersion: number; requestKey: string };
type ScenarioBase = Stamp & { scenarioId: string };
type ScenarioInfo = Stamp & { scenarioId: string | null; teamId: string; name: string };
type LineInput = ScenarioBase & { level: WorkloadJobLevel; readyMonth: string; kind: ScenarioCapacityKind;
  existingUserId: string | null; templateKey: string | null; assumptions: string };
type MonthInput = ScenarioBase & { lineId: string; month: string; points: number | null; reason: string };
type ActualInput = ScenarioBase & { lineId: string; userId: string; effectiveOn: string; actualCapacity: number; reason: string;
  expectedCapacity: { id: string; version: number } | null };
type Receipt = { id: string; version: number; lineId?: string; realizationId?: string };
type Failure = { ok: false; code: typeof workloadFailure[keyof typeof workloadFailure]["code"] | "BOOTSTRAP_REQUIRED"; message: string };
type Event = { receipt: Receipt; before: Prisma.InputJsonValue | null; after: Prisma.InputJsonObject } | Failure;
const monthOn = (month: string) => month + "-01";
const validMonth = (month: string) => typeof month === "string" && month.length === 7 && isISODate(monthOn(month));
const validPoints = (value: number) => typeof value === "number" && Number.isFinite(value) && value >= 0 &&
  value < 1e8 && value === Number(value.toFixed(4));
const manages = (actor: WorkloadActor, teamId: string) => actor.role === "ADMIN" || actor.managedTeamIds.includes(teamId);
const sameVersion = (a: { id: string; version: number } | null, b: ActualInput["expectedCapacity"]) => a ? a.id === b?.id && a.version === b.version : b === null;
function addMonths(month: string, count: number) {
  const date = workloadDate(monthOn(month));
  date.setUTCMonth(date.getUTCMonth() + count);
  return date;
}

async function scenarioMutation(
  db: WorkloadWriteDb, session: Session, input: Stamp & { scenarioId: string | null }, kind: string,
  teamId: string | null, change: (tx: Tx, actor: WorkloadActor) => Promise<Event>, official = false,
) {
  if (!workloadId(input.requestKey) || (input.expectedVersion !== 0 && !workloadVersion(input.expectedVersion)) ||
    (input.scenarioId !== null && !workloadId(input.scenarioId))) return workloadFailure.INVALID;
  return inWorkloadTransaction(db, async (tx) => {
    await lockWorkloadSettingsTx(tx);
    const ready = await requireWorkloadPlanningActor(tx, session);
    if (!ready.ok) return ready;
    const actor = ready.actor;
    if (official && !workloadCan(true, actor, "CONFIGURE")) return workloadFailure.FORBIDDEN;
    const prior = input.scenarioId ? await tx.resourceScenario.findUnique({ where: { id: input.scenarioId } }) : null;
    const team = prior?.teamId ?? teamId;
    if (!team || (teamId && prior && teamId !== prior.teamId) || !manages(actor, team)) return workloadFailure.FORBIDDEN;
    const hash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
    const audit = await tx.workloadAudit.findUnique({ where: { idempotencyKey: input.requestKey } });
    if (audit) {
      const after = audit.after as { hash?: string; receipt?: Receipt } | null;
      return audit.actorId === actor.id && audit.kind === kind && after?.hash === hash && after.receipt
        ? { ok: true as const, value: after.receipt } : workloadFailure.STALE;
    }
    if ((prior?.version ?? 0) !== input.expectedVersion || (input.scenarioId && !prior)) return workloadFailure.STALE;
    const event = await change(tx, actor);
    if ("ok" in event) return event;
    await tx.workloadAudit.create({ data: { kind, entityType: "WORKLOAD_SCENARIO", entityId: event.receipt.id,
      actorId: actor.id, idempotencyKey: input.requestKey, before: event.before ?? undefined,
      after: { ...event.after, hash, receipt: { ...event.receipt } } } });
    return { ok: true as const, value: event.receipt };
  });
}

async function bump(tx: Tx, input: ScenarioBase) {
  const { id, version } = await tx.resourceScenario.update({ where: { id: input.scenarioId, version: input.expectedVersion },
    data: { version: { increment: 1 } }, select: { id: true, version: true } });
  return { id, version };
}

export function saveResourceScenario(db: WorkloadWriteDb, session: Session, input: ScenarioInfo) {
  if (!workloadId(input.teamId) || !workloadId(input.name)) return Promise.resolve(workloadFailure.INVALID);
  return scenarioMutation(db, session, input, "SCENARIO_SAVED", input.teamId, async (tx) => {
    const name = input.name.trim();
    if (!await tx.salesTeam.count({ where: { id: input.teamId } })) return workloadFailure.INVALID;
    const prior = input.scenarioId ? await tx.resourceScenario.findUniqueOrThrow({ where: { id: input.scenarioId } }) : null;
    const saved = prior ? await tx.resourceScenario.update({ where: { id: prior.id, version: prior.version },
      data: { name, version: { increment: 1 } } }) : await tx.resourceScenario.create({ data: { name, teamId: input.teamId } });
    return { receipt: { id: saved.id, version: saved.version }, before: prior ? { name: prior.name } : null, after: { name, teamId: input.teamId } };
  });
}

export function addScenarioCapacityLine(db: WorkloadWriteDb, session: Session, input: LineInput) {
  if (!WORKLOAD_JOB_LEVELS.includes(input.level) || !validMonth(input.readyMonth) ||
    !["REALLOCATION", "ADDITION", "HIRE"].includes(input.kind) || typeof input.assumptions !== "string" ||
    !input.assumptions.trim() || input.assumptions.length > 2_000 ||
    (input.existingUserId !== null && !workloadId(input.existingUserId)) ||
    (input.kind === "REALLOCATION" && !input.existingUserId) ||
    (input.kind === "HIRE" && input.existingUserId !== null) ||
    (input.templateKey !== null && !workloadId(input.templateKey))) return Promise.resolve(workloadFailure.INVALID);
  return scenarioMutation(db, session, input, "SCENARIO_LINE_ADDED", null, async (tx) => {
    if (input.existingUserId && (!await tx.user.count({ where: { id: input.existingUserId, isActive: true, deletedAt: null } }) ||
      await tx.scenarioCapacityLine.count({ where: { scenarioId: input.scenarioId, existingUserId: input.existingUserId } }))) {
      return workloadFailure.INVALID;
    }
    const policy = await getPublishedWorkloadPolicy(tx, monthOn(input.readyMonth));
    const template = policy?.payload.onboardingTemplates.filter((row) => row.level === input.level &&
      ("templateId" in row ? row.templateId === input.templateKey : input.templateKey === "legacy")) ?? [];
    if ((input.templateKey && !template.length) || template.some(({ monthOffset }) => monthOffset > 36)) return workloadFailure.INVALID;
    const { id: lineId } = await tx.scenarioCapacityLine.create({ data: {
      scenarioId: input.scenarioId, level: input.level, readyMonth: workloadDate(monthOn(input.readyMonth)), kind: input.kind,
      existingUserId: input.existingUserId, onboardingTemplateVersionId: template.length ? policy?.id : null,
      templateKey: template.length ? input.templateKey : null, assumptions: input.assumptions.trim(),
    } });
    const rows = new Map(template.map((row) => [row.monthOffset, "templateId" in row ? row.expectedCapacity : row.capacity]));
    if (!rows.has(0)) rows.set(0, null);
    await tx.scenarioCapacityMonth.createMany({ data: [...rows].map(([offset, points]) => ({
      lineId, month: addMonths(input.readyMonth, offset), points, templatePoints: points,
    })) });
    return {
      receipt: { ...await bump(tx, input), lineId }, before: null,
      after: { lineId, level: input.level, readyMonth: input.readyMonth, kind: input.kind, templateKey: input.templateKey, assumptions: input.assumptions.trim() },
    };
  });
}

export function setScenarioCapacityMonth(db: WorkloadWriteDb, session: Session, input: MonthInput) {
  if (!workloadId(input.lineId) || !validMonth(input.month) || !workloadId(input.reason) ||
    (input.points !== null && !validPoints(input.points))) return Promise.resolve(workloadFailure.INVALID);
  return scenarioMutation(db, session, input, "SCENARIO_MONTH_CHANGED", null, async (tx) => {
    const line = await tx.scenarioCapacityLine.findUnique({ where: { id: input.lineId, scenarioId: input.scenarioId } });
    const month = workloadDate(monthOn(input.month));
    if (!line || line.readyMonth > month || diffDays(workloadDay(line.readyMonth), workloadDay(month)) > 1_100) return workloadFailure.INVALID;
    const span = { lineId: line.id, month };
    const old = await tx.scenarioCapacityMonth.findUnique({ where: { lineId_month: span } });
    const data = { points: input.points, reason: input.reason.trim() };
    await tx.scenarioCapacityMonth.upsert({ where: { lineId_month: span }, create: { ...span, ...data },
      update: { ...data, version: { increment: 1 } } });
    return { receipt: { ...await bump(tx, input), lineId: line.id },
      before: old ? { points: old.points?.toNumber() ?? null, reason: old.reason } : null,
      after: { ...data, lineId: line.id, month: input.month } };
  });
}

function validActual(input: ActualInput) {
  return workloadId(input.lineId) && workloadId(input.userId) && isISODate(input.effectiveOn) &&
    workloadId(input.reason) && validPoints(input.actualCapacity) && (input.expectedCapacity === null ||
      (workloadId(input.expectedCapacity?.id) && workloadVersion(input.expectedCapacity?.version)));
}

async function personAndMonth(tx: Tx, input: ActualInput) {
  const effectiveOn = workloadDate(input.effectiveOn);
  const month = workloadDate(monthOn(input.effectiveOn.slice(0, 7)));
  const [line, user, capacity, level] = await Promise.all([
    tx.scenarioCapacityLine.findUnique({ where: { id: input.lineId, scenarioId: input.scenarioId }, include: {
      months: { where: { month } }, realizations: { where: { month }, select: { id: true } },
    } }),
    tx.user.findUnique({ where: { id: input.userId, isActive: true, deletedAt: null }, select: { id: true } }),
    tx.workloadCapacityOverride.findFirst({ where: {
      userId: input.userId, startsOn: { lte: effectiveOn }, OR: [{ endsOn: null }, { endsOn: { gte: effectiveOn } }],
    }, orderBy: { startsOn: "desc" } }),
    tx.workloadStaffLevelHistory.findFirst({ where: {
      userId: input.userId, startsOn: { lte: effectiveOn }, OR: [{ endsOn: null }, { endsOn: { gte: effectiveOn } }],
    }, orderBy: { startsOn: "desc" }, select: { level: true } }),
  ]);
  if (!line || !user || !line.months.length || line.readyMonth > month || (line.existingUserId && line.existingUserId !== user.id) ||
    level?.level !== line.level) return workloadFailure.INVALID;
  if (!sameVersion(capacity, input.expectedCapacity) || line.realizations.length ||
    await tx.scenarioRealization.count({ where: { userId: user.id, month } })) return workloadFailure.STALE;
  return { ok: true as const, line, capacity, effectiveOn, month };
}

export function requestScenarioRealization(db: WorkloadWriteDb, session: Session, input: ActualInput) {
  if (!validActual(input)) return Promise.resolve(workloadFailure.INVALID);
  return scenarioMutation(db, session, input, "SCENARIO_REALIZATION_REQUESTED", null, async (tx, actor) => {
    const ready = await personAndMonth(tx, input);
    if (!ready.ok) return ready;
    const pending = { userId: input.userId, effectiveOn: input.effectiveOn, capacity: input.actualCapacity, reason: input.reason.trim(), actorId: actor.id };
    await tx.scenarioCapacityLine.update({ where: { id: ready.line.id }, data: { pendingRealization: pending } });
    return { receipt: { ...await bump(tx, input), lineId: ready.line.id }, before: ready.line.pendingRealization, after: pending };
  });
}

export function realizeScenario(db: WorkloadWriteDb, session: Session, input: ActualInput) {
  if (!validActual(input)) return Promise.resolve(workloadFailure.INVALID);
  return scenarioMutation(db, session, input, "SCENARIO_REALIZED", null, async (tx, actor) => {
    const ready = await personAndMonth(tx, input);
    if (!ready.ok) return ready;
    const applied = await setCapacityOverride(tx, session, {
      userId: input.userId, effectiveOn: input.effectiveOn, expected: input.expectedCapacity, points: input.actualCapacity, reason: input.reason,
      requestKey: createHash("sha256").update(input.requestKey + ":scenario-capacity").digest("hex"),
    });
    if (!applied.ok) return applied;
    const saved = await tx.scenarioRealization.create({ data: {
      lineId: input.lineId, userId: input.userId, effectiveOn: ready.effectiveOn, month: ready.month, actualCapacity: input.actualCapacity,
      capacityVersionId: applied.value.id, confirmedById: actor.id,
    } });
    if (ready.line.pendingRealization) {
      const pending = ready.line.pendingRealization as { effectiveOn?: string; userId?: string };
      if (pending.effectiveOn === input.effectiveOn && pending.userId === input.userId) {
        await tx.scenarioCapacityLine.update({ where: { id: input.lineId }, data: { pendingRealization: Prisma.DbNull } });
      }
    }
    return { receipt: { ...await bump(tx, input), lineId: input.lineId, realizationId: saved.id },
      before: { projected: ready.line.months[0].points?.toNumber() ?? null, previousCapacity: ready.capacity?.points?.toNumber() ?? null },
      after: { effectiveOn: input.effectiveOn, userId: input.userId, actualCapacity: input.actualCapacity, capacityVersionId: applied.value.id } };
  }, true);
}

export function queryResourceScenarios(db: WorkloadWriteDb, session: Session, teamId: string) {
  if (!workloadId(teamId)) return Promise.resolve(workloadFailure.INVALID);
  return inWorkloadTransaction(db, async (tx) => {
    const ready = await requireWorkloadPlanningActor(tx, session);
    if (!ready.ok) return ready;
    if (!manages(ready.actor, teamId)) return workloadFailure.FORBIDDEN;
    const scenarios = await tx.resourceScenario.findMany({ where: { teamId }, orderBy: [{ name: "asc" }, { id: "asc" }], take: 100,
      include: { lines: { orderBy: { id: "asc" }, include: {
        months: { orderBy: { month: "asc" } }, realizations: { orderBy: { month: "asc" } },
      } } } });
    return { ok: true as const, value: { canRealize: workloadCan(true, ready.actor, "CONFIGURE"),
      scenarios: scenarios.map(({ id, name, version, lines }) => ({ id, name, version, lines: lines.map((line) => ({
        id: line.id, level: line.level, kind: line.kind, readyMonth: workloadDay(line.readyMonth).slice(0, 7), assumptions: line.assumptions,
        templateKey: line.templateKey, templateVersionId: line.onboardingTemplateVersionId, pendingRealization: line.pendingRealization,
        months: line.months.map((month) => {
          const on = workloadDay(month.month);
          const days = calendarDaysInMonth(on);
          const realized = line.realizations.find((row) => row.month.getTime() === month.month.getTime());
          const actualDays = realized ? days - Number(workloadDay(realized.effectiveOn).slice(8, 10)) + 1 : 0;
          const planned = month.points?.toNumber() ?? null;
          const projectedRemaining = actualDays === days ? 0 : planned === null ? null : planned * (days - actualDays) / days;
          return { month: on.slice(0, 7), points: planned, templatePoints: month.templatePoints?.toNumber() ?? null,
            reason: month.reason, projectedRemaining,
            projectedAddition: line.kind === "REALLOCATION" ? 0 : projectedRemaining,
            realized: realized ? { userId: realized.userId, on: workloadDay(realized.effectiveOn),
              actualCapacity: realized.actualCapacity.toNumber(), pointsInMonth: realized.actualCapacity.toNumber() * actualDays / days } : null,
          };
        }),
      })) })) } };
  });
}

export function readScenarioActualBaseline(db: WorkloadWriteDb, session: Session, input: { scenarioId: string; userId: string; on: string }) {
  if (!workloadId(input.scenarioId) || !workloadId(input.userId) || !isISODate(input.on)) return Promise.resolve(workloadFailure.INVALID);
  return inWorkloadTransaction(db, async (tx) => {
    const ready = await requireWorkloadPlanningActor(tx, session);
    if (!ready.ok) return ready;
    const scenario = await tx.resourceScenario.findUnique({ where: { id: input.scenarioId }, select: { teamId: true } });
    if (!scenario || !manages(ready.actor, scenario.teamId)) return workloadFailure.FORBIDDEN;
    const on = workloadDate(input.on);
    const capacity = await tx.workloadCapacityOverride.findFirst({ where: {
      userId: input.userId, startsOn: { lte: on }, OR: [{ endsOn: null }, { endsOn: { gte: on } }],
    }, orderBy: { startsOn: "desc" }, select: { id: true, version: true, points: true } });
    return { ok: true as const, value: capacity ? { id: capacity.id, version: capacity.version, points: capacity.points?.toNumber() ?? null } : null };
  });
}
