import type { Prisma } from "@prisma/client";
import type { WorkloadEffortTemplateKey, WorkloadPhase, WorkloadPolicyPayload } from "./types";
import { isISODate } from "./timelineDates";

export type EffortTemplateCandidate = WorkloadEffortTemplateKey & {
  id: string;
  startsOn: string;
  endsOn: string | null;
  hoursPerWorkingDay: number | null;
  publishedAt?: Date;
};

export type EffortTemplateMatch =
  | { status: "MATCHED"; templateId: string | null; hoursPerWorkingDay: number }
  | { status: "MISSING_TEMPLATE" | "AMBIGUOUS_TEMPLATE" | "MISSING_RATE" };

export function resolveEffortTemplate(
  candidates: readonly EffortTemplateCandidate[],
  key: WorkloadEffortTemplateKey,
  on: string,
  override?: { templateId: string; reason: string | null },
): EffortTemplateMatch {
  if (!isISODate(on)) return { status: "MISSING_TEMPLATE" };
  const eligible = candidates.filter((row) =>
    row.workTypeCode === key.workTypeCode && row.role === key.role && row.intensity === key.intensity &&
    row.startsOn <= on && (row.endsOn === null || on <= row.endsOn),
  );
  const choices = override
    ? eligible.filter((row) => !!override.reason?.trim() && row.id === override.templateId)
    : [
      eligible.filter((row) => row.programTypeCode === key.programTypeCode && row.tier === key.tier),
      eligible.filter((row) => row.programTypeCode === key.programTypeCode && row.tier === "ANY"),
      eligible.filter((row) => row.programTypeCode === "GLOBAL" && row.tier === "ANY"),
    ].find((level) => level.length > 0) ?? [];
  if (choices.length === 0) return { status: "MISSING_TEMPLATE" };
  if (choices.length !== 1) return { status: "AMBIGUOUS_TEMPLATE" };
  const { id, hoursPerWorkingDay } = choices[0];
  if (hoursPerWorkingDay === null || !Number.isFinite(hoursPerWorkingDay) || hoursPerWorkingDay < 0) {
    return { status: "MISSING_RATE" };
  }
  return { status: "MATCHED", templateId: id, hoursPerWorkingDay };
}

// This input is resolved by the server from the native task and current program context.
type EffortProjectionInput = {
  taskId: string;
  userId: string;
  programId: string;
  programTypeCode: string;
  tier: string;
  phase: WorkloadPhase;
  on: string;
  policy: WorkloadPolicyPayload | null;
};

export async function resolveTaskEffortTemplate(
  db: Prisma.TransactionClient, input: EffortProjectionInput,
): Promise<EffortTemplateMatch | { status: "MISSING_ROLE" | "MISSING_WORK_TYPE" }> {
  if (!isISODate(input.on)) return { status: "MISSING_TEMPLATE" };
  const on = new Date(input.on + "T00:00:00Z");
  const task = await db.task.findUnique({
    where: { id: input.taskId },
    select: { assigneeId: true, workTypeCode: true },
  });
  if (!task) return { status: "MISSING_ROLE" };
  const explicit = await db.taskParticipation.findUnique({
    where: { taskId_userId: { taskId: input.taskId, userId: input.userId } },
    select: {
      role: true, intensity: true, templateOverrideId: true, overrideReason: true,
      intensityIntervals: {
        where: { startsOn: { lte: on }, endsOn: { gte: on } },
        select: { intensity: true, overrideRate: true, reason: true },
        take: 1,
      },
    },
  });
  if (!explicit && task.assigneeId !== input.userId) return { status: "MISSING_ROLE" };

  let role = explicit?.role;
  if (!role) {
    const participation = await db.workloadParticipation.findUnique({
      where: { programId_phase_assigneeKey: {
        programId: input.programId, phase: input.phase, assigneeKey: "PERSON:" + input.userId,
      } },
      select: {
        segments: { where: { startsOn: { lte: on }, endsOn: { gte: on } }, select: { sizingRole: true }, take: 1 },
      },
    });
    role = participation?.segments[0]?.sizingRole;
  }
  if (!role) return { status: "MISSING_ROLE" };

  const defaults = input.policy?.programDefaults ?? [];
  const configured = defaults.find((row) => row.programTypeCode === input.programTypeCode && row.tier === input.tier)
    ?? defaults.find((row) => row.programTypeCode === input.programTypeCode && row.tier === "ANY")
    ?? defaults.find((row) => row.programTypeCode === "GLOBAL" && row.tier === "ANY");
  const workTypeCode = task.workTypeCode ?? configured?.workTypeCode ?? input.policy?.defaultWorkTypeCode;
  if (!workTypeCode) return { status: "MISSING_WORK_TYPE" };
  const interval = explicit?.intensityIntervals[0];
  const intensity = interval?.intensity ?? explicit?.intensity ??
    configured?.intensityByRole[role] ?? input.policy?.defaultIntensityByRole?.[role];
  if (!intensity) return { status: "MISSING_TEMPLATE" };

  if (interval?.overrideRate !== null && interval?.overrideRate !== undefined && interval.reason?.trim()) {
    return { status: "MATCHED", templateId: null, hoursPerWorkingDay: interval.overrideRate.toNumber() };
  }
  const rows = await db.effortTemplateVersion.findMany({
    where: {
      workTypeCode, role, intensity, startsOn: { lte: on },
      AND: [
        { OR: [{ endsOn: null }, { endsOn: { gte: on } }] },
        { OR: [
          { programTypeCode: input.programTypeCode, tier: { in: [input.tier, "ANY"] } },
          { programTypeCode: "GLOBAL", tier: "ANY" },
          ...(explicit?.templateOverrideId ? [{ id: explicit.templateOverrideId }] : []),
        ] },
      ],
    },
  });
  return resolveEffortTemplate(rows.map((row) => ({
    ...row,
    startsOn: row.startsOn.toISOString().slice(0, 10), endsOn: row.endsOn?.toISOString().slice(0, 10) ?? null,
    hoursPerWorkingDay: row.hoursPerWorkingDay?.toNumber() ?? null,
  })), { programTypeCode: input.programTypeCode, tier: input.tier, workTypeCode, role, intensity },
  input.on, explicit?.templateOverrideId ? { templateId: explicit.templateOverrideId, reason: explicit.overrideReason } : undefined);
}
