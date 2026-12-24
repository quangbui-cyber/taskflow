import type { PrismaClient } from "@prisma/client";
import { balancePeriod, loadCompanyPersonTotals } from "./balance";
import { calculateWorkload } from "./engine";
import { loadCompanyWorkloadInputs } from "./loadData";
import { workloadCan } from "./policy";
import { planSupportDecision, type SupportDecisionInput } from "./supportDecisions";
import { requireWorkloadPlanningActor } from "./access";
import { isISODate } from "./timelineDates";
import { workloadFailure } from "./validation";

export async function previewBalanceSupport(
  db: PrismaClient, session: { id: string }, input: SupportDecisionInput, month: string, asOf: Date,
) {
  if (!input || !isISODate(month + "-01") || !Number.isFinite(asOf.getTime())) return workloadFailure.INVALID;
  const period = balancePeriod(month, asOf);
  if (input.effectiveOn > period.to) return workloadFailure.INVALID;

  const rollback = new Error("Rollback balance preview");
  async function simulate() {
    let preview: Awaited<ReturnType<typeof compare>> | undefined;
    try {
      await db.$transaction(async (tx) => {
        const ready = await requireWorkloadPlanningActor(tx, session);
        if (!ready.ok) { preview = ready; throw rollback; }
        const program = await tx.workloadProgram.findUnique({ where: { id: input.programId } });
        if (!program || !workloadCan(true, ready.actor, "ASSIGN", {
          programId: program.id, teamId: program.teamId, assigneeUserId: null,
        })) { preview = workloadFailure.FORBIDDEN; throw rollback; }
        preview = await compare(tx);
        throw rollback;
      }, { isolationLevel: "RepeatableRead", timeout: 30_000 });
    } catch (error) {
      if (error !== rollback || !preview) throw error;
      return preview;
    }
    throw new Error("Balance preview did not roll back");
  }

  async function compare(tx: Parameters<typeof loadCompanyWorkloadInputs>[0]) {
    const retained = await tx.workloadParticipation.findUnique({
      where: { id: input.retained?.participationId ?? "", programId: input.programId }, select: { userId: true },
    });
    const helper = input.support?.participationId ? await tx.workloadParticipation.findUnique({
      where: { id: input.support.participationId, programId: input.programId }, select: { userId: true },
    }) : null;
    const newUser = input.support?.participationId === null && input.support.assignee?.kind === "PERSON"
      ? input.support.assignee.userId : null;
    const affected = [...new Set([retained?.userId, helper?.userId, newUser].flatMap((id) => id ? [id] : []))];
    const range = { ...period, previewUserIds: affected };
    const before = await loadCompanyWorkloadInputs(tx, session, range);
    if (!before.ok) return before;
    const applied = await planSupportDecision(tx, session, input);
    if (!applied.ok) return applied;
    const after = await loadCompanyWorkloadInputs(tx, session, range);
    if (!after.ok) return after;
    const a = calculateWorkload(before);
    const b = calculateWorkload(after);
    return { ok: true as const, value: { before: loadCompanyPersonTotals(a, affected), after: loadCompanyPersonTotals(b, affected) } };
  }
  return simulate();
}

export function commitBalanceSupport(
  db: PrismaClient, session: { id: string }, input: SupportDecisionInput, month: string, asOf: Date,
) {
  if (!input || !isISODate(month + "-01") || !Number.isFinite(asOf.getTime())) {
    return Promise.resolve(workloadFailure.INVALID);
  }
  const period = balancePeriod(month, asOf);
  if (input.effectiveOn > period.to) return Promise.resolve(workloadFailure.INVALID);
  return planSupportDecision(db, session, input, async (tx, userIds) => {
    const data = await loadCompanyWorkloadInputs(tx, session, { ...period, previewUserIds: userIds });
    if (!data.ok) throw new Error("Cannot capture Workload balance");
    const result = calculateWorkload(data);
    const users = await tx.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } });
    const names = new Map(users.map(({ id, name }) => [id, name]));
    return {
      month,
      people: loadCompanyPersonTotals(result, userIds).map((row) => ({
        userId: row.userId, name: names.get(row.userId) ?? "Nhân sự",
        points: row.periods[0]?.load.filter(({ layer }) => layer !== "FORECAST").reduce((sum, layer) => sum + layer.knownPoints, 0) ?? null,
        complete: row.periods[0]?.load.filter(({ layer }) => layer !== "FORECAST").every(({ completePoints }) => completePoints !== null) ?? false,
      })),
    };
  });
}
