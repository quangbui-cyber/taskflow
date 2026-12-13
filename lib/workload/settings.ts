import { workloadCan } from "./policy";
import type { CalendarInput } from "./stageAContract";
import { normalizeCalendar, toWorkCalendar } from "./workCalendar";
import { todayVN } from "./timelineDates";
import { createHash } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { requireWorkloadPlanningActor } from "./access";
import { addDays, isISODate } from "./timelineDates";
import {
  WORKLOAD_JOB_LEVELS, WORKLOAD_PHASES, WORKLOAD_ROLES,
  type WorkloadJobLevel, type WorkloadPolicyPayload, type WorkloadRole, type WorkloadIntensity,
} from "./types";

type Tx = Prisma.TransactionClient;
type Db = PrismaClient | Tx;
type SessionUser = { id: string };
type Command = { requestKey: string };
type Snapshot = Prisma.InputJsonValue | null;
type Receipt = Prisma.InputJsonObject;
type Failure = { ok: false; code: "FORBIDDEN" | "BOOTSTRAP_REQUIRED" | "INVALID" | "STALE" | "PERIOD_LOCKED"; message: string };
type Result<T extends Receipt> = { ok: true; value: T } | Failure;
type RowVersion = { id: string; version: number };
type WriteReceipt<T extends Receipt> = (before: Snapshot, after: Snapshot, result: T) => Promise<string>;

const globalDraftId = "workload-policy";
const intensities = ["LIGHT", "MEDIUM", "HEAVY"] as const;
const invalid = { ok: false, code: "INVALID", message: "Dữ liệu cấu hình không hợp lệ" } as const;
const stale = { ok: false, code: "STALE", message: "Cấu hình đã thay đổi. Hãy tải lại trước khi lưu" } as const;
const locked = { ok: false, code: "PERIOD_LOCKED", message: "Kỳ đã khóa" } as const;
const forbidden = { ok: false, code: "FORBIDDEN", message: "Chỉ quản trị viên được sửa cấu hình Workload" } as const;
const day = (value: string) => new Date(value + "T00:00:00Z");
const dayKey = (value: Date) => value.toISOString().slice(0, 10);
const monthStart = (value: Date) => day(dayKey(value).slice(0, 7) + "-01");
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const natural = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const rate = (value: unknown): value is number | null => value === null || (typeof value === "number" && Number.isFinite(value) && value >= 0);
const text = (value: unknown): value is string => typeof value === "string" && !!value.trim();
const has = <T extends string>(values: readonly T[], value: unknown): value is T =>
  typeof value === "string" && values.includes(value as T);
const keysOnly = (value: Record<string, unknown>, keys: readonly string[]) => Object.keys(value).every((key) => keys.includes(key));
const unique = <T>(values: readonly T[]) => new Set(values).size === values.length;
const isMonth = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}$/.test(value) && isISODate(value + "-01");

function validIntensityMap(value: unknown) {
  return record(value) && Object.entries(value).every(([role, intensity]) => has(WORKLOAD_ROLES, role) && has(intensities, intensity));
}

export function validateWorkloadPolicy(value: unknown): value is WorkloadPolicyPayload {
  if (!record(value) || !keysOnly(value, [
    "monthlyPoints", "actualCapacity", "calendarVersionIds", "hoursToPoints", "staffing", "onboardingTemplates",
    "programDefaults", "defaultWorkTypeCode", "defaultIntensityByRole", "approvalWaitDays", "demandTemplates",
  ])) return false;
  const { monthlyPoints, actualCapacity, calendarVersionIds, onboardingTemplates, hoursToPoints, staffing,
    programDefaults, defaultWorkTypeCode, defaultIntensityByRole, approvalWaitDays, demandTemplates } = value;
  if (approvalWaitDays != null && (!natural(approvalWaitDays) || approvalWaitDays > 3_650)) return false;
  if (!Array.isArray(monthlyPoints) || !Array.isArray(actualCapacity) || !Array.isArray(calendarVersionIds) ||
    !Array.isArray(onboardingTemplates) || !rate(hoursToPoints) || !record(staffing) ||
    !keysOnly(staffing, ["allowedLevels"]) || !Array.isArray(staffing.allowedLevels) ||
    !staffing.allowedLevels.every((level: unknown) => has(WORKLOAD_JOB_LEVELS, level)) || !unique(staffing.allowedLevels)) return false;
  if (!calendarVersionIds.every(text) || !unique(calendarVersionIds)) return false;
  if (defaultWorkTypeCode !== undefined && !text(defaultWorkTypeCode)) return false;
  if (defaultIntensityByRole !== undefined && !validIntensityMap(defaultIntensityByRole)) return false;

  const weights = new Map<string, Map<string, number | null>>();
  for (const row of monthlyPoints) {
    if (!record(row) || !keysOnly(row, ["tier", "phase", "sizingRole", "intensity", "points"]) ||
      !text(row.tier) || !has(WORKLOAD_PHASES, row.phase) || !has(WORKLOAD_ROLES, row.sizingRole) ||
      !has(intensities, row.intensity) || !rate(row.points)) return false;
    const key = JSON.stringify([row.tier, row.phase, row.sizingRole]);
    const levels = weights.get(key) ?? new Map<string, number | null>();
    if (levels.has(row.intensity)) return false;
    levels.set(row.intensity, row.points);
    weights.set(key, levels);
  }
  for (const levels of weights.values()) {
    const known = intensities.map((level) => levels.get(level)).filter((n): n is number => typeof n === "number");
    if (known.some((n, index) => index > 0 && n < known[index - 1])) return false;
  }

  const capacityKeys: string[] = [];
  for (const row of actualCapacity) {
    if (!record(row) || !keysOnly(row, ["level", "month", "points"]) ||
      !has(WORKLOAD_JOB_LEVELS, row.level) || !isMonth(row.month) || !rate(row.points)) return false;
    capacityKeys.push(JSON.stringify([row.level, row.month]));
  }
  if (!unique(capacityKeys)) return false;

  const templateKeys: string[] = [];
  for (const row of onboardingTemplates) {
    if (!record(row) || !has(WORKLOAD_JOB_LEVELS, row.level) || !natural(row.monthOffset)) return false;
    if (text(row.templateId)) {
      if (!keysOnly(row, ["templateId", "level", "monthOffset", "expectedCapacity"]) || !rate(row.expectedCapacity)) return false;
      templateKeys.push(JSON.stringify([row.templateId, row.level, row.monthOffset]));
    } else {
      // Policy records published before template IDs are still readable.
      if (!keysOnly(row, ["level", "monthOffset", "capacity"]) || !rate(row.capacity)) return false;
      templateKeys.push(JSON.stringify([null, row.level, row.monthOffset]));
    }
  }
  if (!unique(templateKeys)) return false;

  if (demandTemplates !== undefined) {
    if (!Array.isArray(demandTemplates) || demandTemplates.length > 2_000) return false;
    const keys: string[] = [];
    for (const row of demandTemplates) {
      if (!record(row) || !keysOnly(row, ["programTypeCode", "tier", "phase", "level", "points"]) ||
        !text(row.programTypeCode) || !text(row.tier) || !has(WORKLOAD_PHASES, row.phase) ||
        !has(WORKLOAD_JOB_LEVELS, row.level) || !rate(row.points)) return false;
      keys.push(JSON.stringify([row.programTypeCode, row.tier, row.phase, row.level]));
    }
    if (!unique(keys)) return false;
  }
  if (programDefaults !== undefined) {
    if (!Array.isArray(programDefaults)) return false;
    const defaultKeys: string[] = [];
    for (const row of programDefaults) {
      if (!record(row) || !keysOnly(row, ["programTypeCode", "tier", "workTypeCode", "intensityByRole"]) ||
        !text(row.programTypeCode) || !text(row.tier) || !text(row.workTypeCode) || !validIntensityMap(row.intensityByRole)) return false;
      defaultKeys.push(JSON.stringify([row.programTypeCode, row.tier]));
    }
    if (!unique(defaultKeys)) return false;
  }
  return true;
}

/** Settings, period transitions and official apply share this transaction lock. */
export async function lockWorkloadSettingsTx(tx: Tx) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('workload:settings'))`;
}

export async function hasWorkloadPeriodLock(db: Tx, from: Date, through: Date | null = null) {
  return !!await db.workloadPeriodLock.findFirst({
    where: { month: { gte: monthStart(from), ...(through ? { lte: monthStart(through) } : {}) } },
    select: { month: true },
  });
}

async function mutateSettings<T extends Receipt>(
  db: Db, session: SessionUser,
  command: { kind: string; entityId: string; input: Command },
  apply: (tx: Tx, actorId: string, write: WriteReceipt<T>) => Promise<Result<T>>,
): Promise<Result<T>> {
  const { requestKey } = command.input;
  if (!text(requestKey) || requestKey.length > 160) return invalid;
  const execute = async (tx: Tx): Promise<Result<T>> => {
    const preliminary = await requireWorkloadPlanningActor(tx, session);
    if (!preliminary.ok) return preliminary;
    if (preliminary.actor.role !== "ADMIN") return forbidden;
    await lockWorkloadSettingsTx(tx);
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${session.id} FOR SHARE`;
    const current = await requireWorkloadPlanningActor(tx, session);
    if (!current.ok) return current;
    if (current.actor.role !== "ADMIN") return forbidden;

    const hash = createHash("sha256").update(JSON.stringify(command.input)).digest("hex");
    const previous = await tx.workloadAudit.findUnique({ where: { idempotencyKey: requestKey } });
    if (previous) {
      if (previous.actorId !== current.actor.id || previous.kind !== command.kind || previous.entityId !== command.entityId ||
        !record(previous.after) || previous.after.requestHash !== hash || !record(previous.after.result)) return stale;
      return { ok: true, value: previous.after.result as T };
    }
    const write: WriteReceipt<T> = async (before, after, result) => {
      const audit = await tx.workloadAudit.create({ data: {
        actorId: current.actor.id, entityType: "WORKLOAD_SETTINGS", entityId: command.entityId, kind: command.kind,
        idempotencyKey: requestKey, before: before ?? Prisma.JsonNull, after: { state: after, requestHash: hash, result },
      } });
      return audit.id;
    };
    return apply(tx, current.actor.id, write);
  };
  return "$transaction" in db ? db.$transaction(execute) : execute(db);
}

const draftData = (value: { version: number; effectiveFrom: Date; payload: Prisma.JsonValue; publishedPolicyId: string | null }) =>
  ({ version: value.version, effectiveFrom: dayKey(value.effectiveFrom), payload: value.payload, publishedPolicyId: value.publishedPolicyId });

export function savePolicyDraft(db: Db, session: SessionUser, input: Command & {
  expectedVersion: number; effectiveFrom: string; payload: unknown;
}) {
  const { expectedVersion, effectiveFrom, payload } = input;
  if (!natural(expectedVersion) || !isISODate(effectiveFrom) || !validateWorkloadPolicy(payload)) {
    return Promise.resolve(invalid);
  }
  return mutateSettings<{ version: number }>(db, session, { kind: "POLICY_DRAFT_SAVED", entityId: globalDraftId, input },
    async (tx, actorId, write) => {
      const previous = await tx.workloadPolicyDraft.findUnique({ where: { id: globalDraftId } });
      if ((previous?.version ?? 0) !== expectedVersion) return stale;
      const data = {
        effectiveFrom: day(effectiveFrom), payload: payload as Prisma.InputJsonObject, version: expectedVersion + 1,
        updatedById: actorId, publishedPolicyId: null,
      };
      const saved = previous
        ? await tx.workloadPolicyDraft.update({ where: { id: globalDraftId, version: expectedVersion }, data })
        : await tx.workloadPolicyDraft.create({ data: { id: globalDraftId, ...data } });
      const result = { version: saved.version };
      await write(previous ? draftData(previous) : null, draftData(saved), result);
      return { ok: true, value: result };
    });
}

export function publishPolicy(db: Db, session: SessionUser, input: Command & { expectedVersion: number }) {
  if (!natural(input.expectedVersion)) return Promise.resolve(invalid);
  return mutateSettings<{ id: string; version: number; draftVersion: number }>(db, session,
    { kind: "POLICY_PUBLISHED", entityId: globalDraftId, input }, async (tx, actorId, write) => {
      const draft = await tx.workloadPolicyDraft.findUnique({ where: { id: globalDraftId } });
      if (!draft || draft.version !== input.expectedVersion || draft.publishedPolicyId) return stale;
      if (!validateWorkloadPolicy(draft.payload)) return invalid;
      const calendarCount = await tx.workCalendarVersion.count({ where: { id: { in: draft.payload.calendarVersionIds } } });
      if (calendarCount !== draft.payload.calendarVersionIds.length) return invalid;
      const versions = await tx.workloadPolicyVersion.findFirst({ orderBy: { version: "desc" }, select: { version: true } });
      const nextEffective = await tx.workloadPolicyVersion.findFirst({
        where: { effectiveFrom: { gt: draft.effectiveFrom } }, orderBy: { effectiveFrom: "asc" }, select: { effectiveFrom: true },
      });
      if (await hasWorkloadPeriodLock(tx, draft.effectiveFrom,
        nextEffective ? day(addDays(dayKey(nextEffective.effectiveFrom), -1)) : null)) return locked;
      const published = await tx.workloadPolicyVersion.create({
        data: { effectiveFrom: draft.effectiveFrom, version: (versions?.version ?? 0) + 1, payload: draft.payload as Prisma.InputJsonObject },
      });
      const marked = await tx.workloadPolicyDraft.update({
        where: { id: draft.id, version: draft.version },
        data: { version: { increment: 1 }, publishedPolicyId: published.id, updatedById: actorId },
      });
      const result = { id: published.id, version: published.version, draftVersion: marked.version };
      await write(draftData(draft), draftData(marked), result);
      return { ok: true, value: result };
    });
}

export async function getPublishedWorkloadPolicy(db: Tx, on: string) {
  if (!isISODate(on)) return null;
  const row = await db.workloadPolicyVersion.findFirst({
    where: { effectiveFrom: { lte: day(on) } }, orderBy: [{ effectiveFrom: "desc" }, { version: "desc" }],
  });
  return row && validateWorkloadPolicy(row.payload) ? { ...row, payload: row.payload } : null;
}

type DatedInput = Command & { userId: string; effectiveOn: string; expected: RowVersion | null };
const sameVersion = (row: RowVersion | null, expected: RowVersion | null) =>
  row === null ? expected === null : row.id === expected?.id && row.version === expected.version;
const endingBefore = (row: { startsOn: Date } | null) => row ? day(addDays(dayKey(row.startsOn), -1)) : null;
const entitySpan = (row: RowVersion & { startsOn: Date; endsOn: Date | null }) => ({
  id: row.id, version: row.version, startsOn: dayKey(row.startsOn), endsOn: row.endsOn ? dayKey(row.endsOn) : null,
});

export function setStaffLevel(db: Db, session: SessionUser, input: DatedInput & { level: WorkloadJobLevel }) {
  if (!text(input.userId) || !isISODate(input.effectiveOn) || !has(WORKLOAD_JOB_LEVELS, input.level)) return Promise.resolve(invalid);
  return mutateSettings<RowVersion>(db, session, { kind: "STAFF_LEVEL_SET", entityId: input.userId, input },
    async (tx, _actorId, write) => {
      if (!await tx.user.findUnique({ where: { id: input.userId, isActive: true, deletedAt: null }, select: { id: true } })) return invalid;
      const startsOn = day(input.effectiveOn);
      const [prior, next] = await Promise.all([
        tx.workloadStaffLevelHistory.findFirst({
          where: { userId: input.userId, startsOn: { lte: startsOn }, OR: [{ endsOn: null }, { endsOn: { gte: startsOn } }] },
          orderBy: { startsOn: "desc" },
        }),
        tx.workloadStaffLevelHistory.findFirst({ where: { userId: input.userId, startsOn: { gt: startsOn } }, orderBy: { startsOn: "asc" } }),
      ]);
      if (!sameVersion(prior, input.expected)) return stale;
      const endsOn = prior ? prior.endsOn : endingBefore(next);
      if (await hasWorkloadPeriodLock(tx, startsOn, endsOn)) return locked;
      let row;
      if (prior && dayKey(prior.startsOn) === input.effectiveOn) {
        row = await tx.workloadStaffLevelHistory.update({
          where: { id: prior.id, version: prior.version }, data: { level: input.level, version: { increment: 1 } },
        });
      } else {
        if (prior) await tx.workloadStaffLevelHistory.update({
          where: { id: prior.id, version: prior.version },
          data: { endsOn: day(addDays(input.effectiveOn, -1)), version: { increment: 1 } },
        });
        row = await tx.workloadStaffLevelHistory.create({ data: { userId: input.userId, startsOn, endsOn, level: input.level } });
      }
      const result = { id: row.id, version: row.version };
      await write(prior ? { ...entitySpan(prior), level: prior.level } : null, { ...entitySpan(row), level: row.level }, result);
      return { ok: true, value: result };
    });
}

export function setCapacityOverride(db: Db, session: SessionUser, input: DatedInput & { points: number | null; reason: string }) {
  if (!text(input.userId) || !isISODate(input.effectiveOn) || !text(input.reason) || !rate(input.points) ||
    (input.points !== null && (input.points >= 100_000_000 || new Prisma.Decimal(input.points).decimalPlaces() > 4))) {
    return Promise.resolve(invalid);
  }
  return mutateSettings<RowVersion>(db, session, { kind: "CAPACITY_OVERRIDE_SET", entityId: input.userId, input },
    async (tx, _actorId, write) => {
      if (!await tx.user.findUnique({ where: { id: input.userId, isActive: true, deletedAt: null }, select: { id: true } })) return invalid;
      const startsOn = day(input.effectiveOn);
      const [prior, next] = await Promise.all([
        tx.workloadCapacityOverride.findFirst({
          where: { userId: input.userId, startsOn: { lte: startsOn }, OR: [{ endsOn: null }, { endsOn: { gte: startsOn } }] },
          orderBy: { startsOn: "desc" },
        }),
        tx.workloadCapacityOverride.findFirst({ where: { userId: input.userId, startsOn: { gt: startsOn } }, orderBy: { startsOn: "asc" } }),
      ]);
      if (!sameVersion(prior, input.expected)) return stale;
      const endsOn = prior ? prior.endsOn : endingBefore(next);
      if (await hasWorkloadPeriodLock(tx, startsOn, endsOn)) return locked;
      const data = { points: input.points, reason: input.reason.trim() };
      let row;
      if (prior && dayKey(prior.startsOn) === input.effectiveOn) {
        row = await tx.workloadCapacityOverride.update({
          where: { id: prior.id, version: prior.version }, data: { ...data, version: { increment: 1 } },
        });
      } else {
        if (prior) await tx.workloadCapacityOverride.update({
          where: { id: prior.id, version: prior.version },
          data: { endsOn: day(addDays(input.effectiveOn, -1)), version: { increment: 1 } },
        });
        row = await tx.workloadCapacityOverride.create({ data: { ...data, userId: input.userId, startsOn, endsOn } });
      }
      const snapshot = (item: typeof row) => ({ ...entitySpan(item), points: item.points?.toString() ?? null, reason: item.reason });
      const result = { id: row.id, version: row.version };
      await write(prior ? snapshot(prior) : null, snapshot(row), result);
      return { ok: true, value: result };
    });
}

type GrantInput = Command & {
  kind: "TEAM_MANAGER" | "PROGRAM_COORDINATOR"; scopeId: string; userId: string;
  granted: boolean; expectedGranted: boolean;
};

export function setGrant(db: Db, session: SessionUser, input: GrantInput) {
  if (!text(input.scopeId) || !text(input.userId) || !["TEAM_MANAGER", "PROGRAM_COORDINATOR"].includes(input.kind) ||
    typeof input.granted !== "boolean" || typeof input.expectedGranted !== "boolean") return Promise.resolve(invalid);
  const entityId = JSON.stringify([input.kind, input.scopeId, input.userId]);
  return mutateSettings<{ granted: boolean }>(db, session, { kind: "GRANT_SET", entityId, input },
    async (tx, _actorId, write) => {
      if (!await tx.user.findUnique({ where: { id: input.userId, ...(input.granted ? { isActive: true, deletedAt: null } : {}) }, select: { id: true } })) return invalid;
      const scope = input.kind === "TEAM_MANAGER"
        ? await tx.salesTeam.findUnique({ where: { id: input.scopeId }, select: { id: true } })
        : await tx.workloadProgram.findUnique({ where: { id: input.scopeId }, select: { id: true } });
      if (!scope) return invalid;
      const team = { teamId: input.scopeId, userId: input.userId };
      const program = { programId: input.scopeId, userId: input.userId };
      const prior = input.kind === "TEAM_MANAGER"
        ? await tx.workloadTeamManager.findUnique({ where: { teamId_userId: team } })
        : await tx.workloadProgramCoordinator.findUnique({ where: { programId_userId: program } });
      if (!!prior !== input.expectedGranted) return stale;
      if (input.granted !== !!prior) {
        if (input.kind === "TEAM_MANAGER") {
          if (input.granted) await tx.workloadTeamManager.create({ data: team });
          else await tx.workloadTeamManager.delete({ where: { teamId_userId: team } });
        } else if (input.granted) await tx.workloadProgramCoordinator.create({ data: program });
        else await tx.workloadProgramCoordinator.delete({ where: { programId_userId: program } });
      }
      const result = { granted: input.granted };
      await write({ granted: !!prior }, result, result);
      return { ok: true, value: result };
    });
}

export function setPeriodLock(db: Db, session: SessionUser, input: Command & { month: string; reason: string }) {
  if (!isMonth(input.month) || !text(input.reason)) return Promise.resolve(invalid);
  return mutateSettings<{ month: string; locked: boolean }>(db, session,
    { kind: "PERIOD_LOCKED", entityId: input.month, input }, async (tx, _actorId, write) => {
      const month = day(input.month + "-01");
      if (await tx.workloadPeriodLock.findUnique({ where: { month } })) return stale;
      const result = { month: input.month, locked: true };
      const openedAuditId = await write(null, { ...result, reason: input.reason.trim() }, result);
      await tx.workloadPeriodLock.create({ data: { month, reason: input.reason.trim(), openedAuditId } });
      return { ok: true, value: result };
    });
}

export function reopenWorkloadPeriod(db: Db, session: SessionUser, input: Command & {
  month: string; expectedOpenedAuditId: string; reason: string;
}) {
  if (!isMonth(input.month) || !text(input.reason) || !text(input.expectedOpenedAuditId)) return Promise.resolve(invalid);
  return mutateSettings<{ month: string; locked: boolean }>(db, session,
    { kind: "PERIOD_REOPENED", entityId: input.month, input }, async (tx, _actorId, write) => {
      const month = day(input.month + "-01");
      const recent = await tx.workloadPeriodLock.findUnique({ where: { month } });
      if (recent?.openedAuditId !== input.expectedOpenedAuditId) return stale;
      await tx.workloadPeriodLock.delete({ where: { month, openedAuditId: input.expectedOpenedAuditId } });
      const result = { month: input.month, locked: false };
      await write({ reason: recent.reason, openedAuditId: recent.openedAuditId }, { ...result, reason: input.reason.trim() }, result);
      return { ok: true, value: result };
    });
}

type EffortInput = Command & {
  programTypeCode: string; workTypeCode: string; tier: string;
  role: WorkloadRole; intensity: WorkloadIntensity; effectiveFrom: string;
  hours: number | null; reason: string; expected: RowVersion | null;
};

export function publishEffortRate(db: Db, session: SessionUser, input: EffortInput) {
  const { programTypeCode, workTypeCode, tier, role, intensity, hours, effectiveFrom, reason } = input;
  if (![programTypeCode, workTypeCode, tier, reason].every((s) => text(s) && s.length <= 240) ||
    !has(WORKLOAD_ROLES, role) || !has(intensities, intensity) || !isISODate(effectiveFrom) || !rate(hours) ||
    (hours !== null && (hours >= 1e8 || hours !== Number(hours.toFixed(4))))) return Promise.resolve(invalid);
  const key = { programTypeCode: programTypeCode.trim(), workTypeCode: workTypeCode.trim(), tier: tier.trim(), role, intensity };
  return mutateSettings<{ id: string; version: number }>(db, session, {
    kind: "EFFORT_RATE_PUBLISHED", entityId: JSON.stringify(key), input,
  }, async (tx, _actor, write) => {
    const startsOn = day(effectiveFrom);
    const [rows, next] = await Promise.all([
      tx.effortTemplateVersion.findMany({
        where: { ...key, startsOn: { lte: startsOn }, OR: [{ endsOn: null }, { endsOn: { gte: startsOn } }] }, take: 2,
      }),
      tx.effortTemplateVersion.findFirst({ where: { ...key, startsOn: { gt: startsOn } }, orderBy: { startsOn: "asc" } }),
    ]);
    if (rows.length > 1) return stale;
    const prior = rows[0] ?? null;
    if (!sameVersion(prior, input.expected) || prior?.startsOn.getTime() === startsOn.getTime()) return stale;
    const endsOn = endingBefore(next);
    if (await hasWorkloadPeriodLock(tx, startsOn, endsOn)) return locked;
    if (prior) {
      await tx.effortTemplateVersion.update({ where: { id: prior.id, version: prior.version }, data: {
        endsOn: day(addDays(effectiveFrom, -1)), version: { increment: 1 },
      } });
    }
    const row = await tx.effortTemplateVersion.create({ data: { ...key, startsOn, endsOn, hoursPerWorkingDay: hours } });
    const receipt = { id: row.id, version: row.version };
    await write(prior ? { ...entitySpan(prior), hours: prior.hoursPerWorkingDay?.toNumber() ?? null } : null,
      { ...entitySpan(row), ...key, hours, reason: reason.trim() }, receipt);
    return { ok: true, value: receipt };
  });
}

export function publishSettingsCalendar(db: Db, session: SessionUser, input: Command & CalendarInput & {
  expectedVersion: number; reason: string;
}) {
  const calendar = normalizeCalendar(input);
  if (!calendar || !natural(input.expectedVersion) || !text(input.reason) || input.reason.length > 240 ||
    !text(input.projectId)) return Promise.resolve(invalid);
  return mutateSettings<{ id: string; version: number }>(db, session, {
    kind: "SETTINGS_CALENDAR_PUBLISHED", entityId: input.projectId, input,
  }, async (tx, _actor, write) => {
    const project = await tx.project.findUnique({ where: { id: input.projectId }, select: { id: true } });
    if (!project) return invalid;
    const effectiveFrom = day(input.effectiveFrom);
    const latest = await tx.workCalendarVersion.findFirst({ where: { projectId: input.projectId }, orderBy: { version: "desc" } });
    if ((latest?.version ?? 0) !== input.expectedVersion) return stale;
    const next = await tx.workCalendarVersion.findFirst({
      where: { projectId: input.projectId, effectiveFrom: { gt: effectiveFrom } },
      orderBy: { effectiveFrom: "asc" },
    });
    if (await hasWorkloadPeriodLock(tx, effectiveFrom, next ? day(addDays(dayKey(next.effectiveFrom), -1)) : null)) return locked;
    const row = await tx.workCalendarVersion.create({ data: {
      projectId: input.projectId, effectiveFrom, version: input.expectedVersion + 1, ...calendar,
    } });
    const receipt = { id: row.id, version: row.version };
    await write(latest ? { id: latest.id, version: latest.version } : null,
      { ...receipt, ...calendar, effectiveFrom: input.effectiveFrom, reason: input.reason.trim() }, receipt);
    return { ok: true, value: receipt };
  });
}

export async function queryWorkloadSettings(db: Db, session: SessionUser, now = new Date()) {
  const asOf = todayVN(now);
  const read = async (tx: Tx) => {
    const ready = await requireWorkloadPlanningActor(tx, session);
    if (!ready.ok) return ready;
    const published = await getPublishedWorkloadPolicy(tx, asOf);
    const [versions, templates] = await Promise.all([
      tx.workloadPolicyVersion.findMany({ orderBy: { version: "desc" }, take: 25, select: { version: true, effectiveFrom: true } }),
      tx.effortTemplateVersion.findMany({ orderBy: [{ startsOn: "desc" }, { id: "asc" }], take: 500 }),
    ]);
    const current = {
      asOf, policy: published?.payload ?? null, version: published?.version ?? 0,
      versions: versions.map(({ version, effectiveFrom }) => ({ version, from: dayKey(effectiveFrom) })),
      templates: templates.map((row) => ({
        ...entitySpan(row), programTypeCode: row.programTypeCode, workTypeCode: row.workTypeCode,
        tier: row.tier, role: row.role, intensity: row.intensity, hoursPerWorkingDay: row.hoursPerWorkingDay?.toNumber() ?? null,
      })),
    };
    if (!workloadCan(true, ready.actor, "CONFIGURE")) return { ok: true as const, value: { ...current, admin: null } };
    const [draft, staff, history, overrides, teams, programs, teamGrants, programGrants, locks, projects, calendars] = await Promise.all([
      tx.workloadPolicyDraft.findUnique({ where: { id: globalDraftId } }),
      tx.user.findMany({ where: { isActive: true, deletedAt: null }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
      tx.workloadStaffLevelHistory.findMany({ orderBy: { startsOn: "desc" }, take: 2_000 }),
      tx.workloadCapacityOverride.findMany({ orderBy: { startsOn: "desc" }, take: 2_000 }),
      tx.salesTeam.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
      tx.workloadProgram.findMany({ select: { id: true, canonicalKey: true }, orderBy: { canonicalKey: "asc" } }),
      tx.workloadTeamManager.findMany({ select: { teamId: true, userId: true } }),
      tx.workloadProgramCoordinator.findMany({ select: { programId: true, userId: true } }),
      tx.workloadPeriodLock.findMany({ orderBy: { month: "desc" } }),
      tx.project.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
      tx.workCalendarVersion.findMany({ orderBy: [{ version: "desc" }, { id: "asc" }], take: 2_000 }),
    ]);
    return { ok: true as const, value: { ...current, admin: {
      draft: draft && validateWorkloadPolicy(draft.payload) ? {
        version: draft.version, effectiveFrom: dayKey(draft.effectiveFrom), payload: draft.payload, published: !!draft.publishedPolicyId,
      } : null,
      staff, teams, programs: programs.map(({ id, canonicalKey }) => ({ id, name: canonicalKey })), projects,
      staffHistory: history.map((row) => ({ ...entitySpan(row), userId: row.userId, level: row.level })),
      overrides: overrides.map((row) => ({ ...entitySpan(row), userId: row.userId, points: row.points?.toNumber() ?? null, reason: row.reason })),
      locks: locks.map(({ month, reason, openedAuditId }) => ({ month: dayKey(month).slice(0, 7), reason, openedAuditId })),
      teamGrants, programGrants, calendars: calendars.flatMap((row) => {
        const normalized = toWorkCalendar(row);
        return normalized ? [{ ...normalized, id: row.id, projectId: row.projectId, version: row.version }] : [];
      }),
    } } };
  };
  return "$transaction" in db ? db.$transaction(read, { isolationLevel: "RepeatableRead" }) : read(db);
}

export type WorkloadSettingsData = Extract<Awaited<ReturnType<typeof queryWorkloadSettings>>, { ok: true }>["value"];

export type WorkloadSettingsCommand =
  | { kind: "save"; data: Parameters<typeof savePolicyDraft>[2] }
  | { kind: "publish"; data: Parameters<typeof publishPolicy>[2] }
  | { kind: "staff"; data: Parameters<typeof setStaffLevel>[2] }
  | { kind: "capacity"; data: Parameters<typeof setCapacityOverride>[2] }
  | { kind: "grant"; data: Parameters<typeof setGrant>[2] }
  | { kind: "lock"; data: Parameters<typeof setPeriodLock>[2] }
  | { kind: "reopen"; data: Parameters<typeof reopenWorkloadPeriod>[2] }
  | { kind: "calendar"; data: Parameters<typeof publishSettingsCalendar>[2] }
  | { kind: "effort"; data: Parameters<typeof publishEffortRate>[2] };

export function dispatchWorkloadSettings(db: Db, user: SessionUser, command: WorkloadSettingsCommand) {
  if (!command?.data) return Promise.resolve(invalid);
  switch (command.kind) {
    case "save": return savePolicyDraft(db, user, command.data);
    case "publish": return publishPolicy(db, user, command.data);
    case "staff": return setStaffLevel(db, user, command.data);
    case "capacity": return setCapacityOverride(db, user, command.data);
    case "grant": return setGrant(db, user, command.data);
    case "lock": return setPeriodLock(db, user, command.data);
    case "reopen": return reopenWorkloadPeriod(db, user, command.data);
    case "calendar": return publishSettingsCalendar(db, user, command.data);
    case "effort": return publishEffortRate(db, user, command.data);
    default: return Promise.resolve(invalid);
  }
}
