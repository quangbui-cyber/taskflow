import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { saveParticipationSegments } from "../../lib/workload/participations";
import { linkScopeTasks, saveScope } from "../../lib/workload/scopes";
import type { SupportDecisionInput } from "../../lib/workload/supportDecisions";
import type { WorkloadParticipationSegment } from "../../lib/workload/types";
import { assertWorkloadDatabaseIdentity } from "./workloadTestDb";
import { withWorkloadSupportFixture } from "./workloadSupportFixture";

export const balanceMonth = "2031-06";
export const from = balanceMonth + "-01";
export const middle = balanceMonth + "-16";
export const to = balanceMonth + "-30";
export const balanceFixtureTitle = "WL31 Dự án trọng tâm";
const day = (date: string) => new Date(date + "T00:00:00Z");

export function balanceSegment(startsOn: string, endsOn: string, sizingRole: WorkloadParticipationSegment["sizingRole"],
  intensity: WorkloadParticipationSegment["intensity"]): WorkloadParticipationSegment {
  return { startsOn, endsOn, sizingRole, intensity, adjustmentFactor: 1, adjustmentReason: null };
}

type SupportFixture = Parameters<Parameters<typeof withWorkloadSupportFixture>[0]>[0];

async function setup(f: SupportFixture, ids: { teamA: string; teamB: string; project: string; program: string; policy: string }) {
  return f.db.$transaction(async (tx) => {
    await assertWorkloadDatabaseIdentity(tx);
    await tx.user.update({ where: { id: f.lead }, data: { name: "WL31 Minh (AM)" } });
    await tx.user.update({ where: { id: f.helper }, data: { name: "WL31 An (AE)" } });
    await tx.user.update({ where: { id: f.reviewer }, data: { name: "WL31 Lan (co-lead)" } });
    await tx.salesTeam.createMany({ data: [
      { id: ids.teamA, name: "WL31 A " + ids.teamA },
      { id: ids.teamB, name: "WL31 B " + ids.teamB },
    ] });
    await tx.project.update({ where: { id: f.projectId }, data: { name: balanceFixtureTitle, status: "ON_PROCESS" } });
    await tx.workloadProgram.update({ where: { id: f.programId }, data: { teamId: ids.teamA, tier: "A" } });
    await tx.project.create({ data: { id: ids.project, name: "WL31 Dự án đội khác", status: "ON_PROCESS", ownerId: f.admin } });
    await tx.workloadProgram.create({ data: { id: ids.program, canonicalKey: ids.program, teamId: ids.teamB, tier: "A" } });
    await tx.sourceBinding.create({ data: { programId: ids.program, kind: "PROJECT", sourceId: ids.project,
      phase: "DELIVERY", layer: "CONFIRMED", effectiveFrom: day(from) } });
    const version = (await tx.workloadPolicyVersion.aggregate({ _max: { version: true } }))._max.version ?? 0;
    await tx.workloadPolicyVersion.create({ data: { id: ids.policy, version: version + 1, effectiveFrom: day(from), payload: {
      actualCapacity: [{ level: "AM", month: balanceMonth, points: 11 }, { level: "AE", month: balanceMonth, points: 10 }],
      monthlyPoints: [
        { tier: "A", phase: "DELIVERY", sizingRole: "LEAD", intensity: "HEAVY", points: 10 },
        { tier: "A", phase: "DELIVERY", sizingRole: "LEAD", intensity: "MEDIUM", points: 6 },
        { tier: "A", phase: "DELIVERY", sizingRole: "LEAD", intensity: "LIGHT", points: 2 },
        { tier: "A", phase: "DELIVERY", sizingRole: "SUPPORT", intensity: "LIGHT", points: 7 },
      ],
      calendarVersionIds: [], hoursToPoints: null, staffing: { allowedLevels: [] }, onboardingTemplates: [],
    } } });
    const actor = { id: f.admin };
    const kept = [balanceSegment(from, balanceMonth + "-15", "LEAD", "HEAVY"), balanceSegment(middle, to, "LEAD", "MEDIUM")];
    const primary = await saveParticipationSegments(tx, actor, {
      programId: f.programId, expectedProgramVersion: f.scope.programVersion, requestKey: randomUUID(), effectiveOn: from,
      participationId: f.primary.id, expectedVersion: f.primary.version, segments: kept,
    });
    assert.ok(primary.ok);
    const coLead = await saveParticipationSegments(tx, actor, {
      programId: f.programId, expectedProgramVersion: primary.value.programVersion, requestKey: randomUUID(), effectiveOn: from,
      participationId: null, expectedVersion: 0, phase: "DELIVERY", requiredLevel: "AM", assignee: { kind: "PERSON", userId: f.reviewer },
      segments: [balanceSegment(from, to, "LEAD", "LIGHT")],
    });
    assert.ok(coLead.ok);
    const cross = await saveParticipationSegments(tx, actor, {
      programId: ids.program, expectedProgramVersion: 1, requestKey: randomUUID(), effectiveOn: from,
      participationId: null, expectedVersion: 0, phase: "DELIVERY", requiredLevel: "AM", assignee: { kind: "PERSON", userId: f.lead },
      segments: [balanceSegment(from, to, "LEAD", "LIGHT")],
    });
    assert.ok(cross.ok);
    const secondary = await saveScope(tx, actor, {
      programId: f.programId, expectedProgramVersion: coLead.value.programVersion, requestKey: randomUUID(),
      scopeId: null, expectedVersion: 0, title: "Kiểm tra song song",
    });
    assert.ok(secondary.ok);
    const link = await linkScopeTasks(tx, actor, {
      programId: f.programId, expectedProgramVersion: secondary.value.programVersion, requestKey: randomUUID(),
      scopeId: secondary.value.id, expectedVersion: secondary.value.version, taskIds: [f.tasks[0].id],
    });
    assert.ok(link.ok);

    const decision: SupportDecisionInput = {
      programId: f.programId, expectedProgramVersion: link.value.programVersion, requestKey: randomUUID(),
      reason: "Chia mảng triển khai từ ngày 16", effectiveOn: middle,
      retained: { participationId: primary.value.id, expectedVersion: primary.value.version, segments: [balanceSegment(middle, to, "LEAD", "MEDIUM")] },
      support: { participationId: null, expectedVersion: 0, requiredLevel: "AE", phase: "DELIVERY",
        assignee: { kind: "PERSON", userId: f.helper }, segments: [balanceSegment(middle, to, "SUPPORT", "LIGHT")] },
      scopes: [{ scopeId: f.scope.id, expectedVersion: f.scope.version, title: "Lắp đặt",
        responsibilities: [
          { allocation: "RETAINED", kind: "COORDINATE", startsOn: middle, endsOn: to },
          { allocation: "SUPPORT", kind: "EXECUTE", startsOn: middle, endsOn: to },
        ] }],
      handovers: [],
    };
    return { decision, main: primary.value, cross: cross.value, coLead: coLead.value, secondary: link.value };
  });
}

export async function withWorkloadBalanceFixture<T>(
  run: (f: SupportFixture & Awaited<ReturnType<typeof setup>> & { teamId: string; otherProjectId: string }) => Promise<T>,
) {
  return withWorkloadSupportFixture(async (f) => {
    const [teamA, teamB, project, program, policy] = Array.from({ length: 5 }, () => randomUUID());
    try {
      const prepared = await setup(f, { teamA, teamB, project, program, policy });
      return await run({ ...f, ...prepared, teamId: teamA, otherProjectId: project });
    } finally {
      await f.db.$transaction(async (tx) => {
        await assertWorkloadDatabaseIdentity(tx);
        const requests = await tx.assignmentRequest.findMany({
          where: { authorId: { in: f.users }, participation: { programId: f.programId } }, select: { id: true },
        });
        const requestIds = requests.map(({ id }) => id);
        const participationIds = (await tx.workloadParticipation.findMany({ where: { programId: f.programId }, select: { id: true } })).map(({ id }) => id);
        await tx.workloadAudit.deleteMany({ where: { actorId: { in: f.users }, entityType: "WORKLOAD_ASSIGNMENT_REQUEST",
          entityId: { in: [...requestIds, ...participationIds] } } });
        await tx.assignmentRequest.deleteMany({ where: { id: { in: requestIds } } });
        await tx.participationSegment.deleteMany({ where: { participation: { programId: program } } });
        await tx.workloadParticipation.deleteMany({ where: { programId: program } });
        await tx.sourceBinding.deleteMany({ where: { programId: program } });
        await tx.workloadAudit.deleteMany({ where: { actorId: f.admin, entityId: program } });
        await tx.workloadProgram.deleteMany({ where: { id: program, canonicalKey: program } });
        await tx.project.deleteMany({ where: { id: project } });
        await tx.workloadProgram.updateMany({ where: { id: f.programId, teamId: teamA }, data: { teamId: null } });
        await tx.salesTeam.deleteMany({ where: { id: { in: [teamA, teamB] } } });
        if (await tx.workloadPolicyVersion.findUnique({ where: { id: policy }, select: { id: true } })) {
          await tx.$executeRaw`ALTER TABLE "WorkloadPolicyVersion" DISABLE TRIGGER "WorkloadPolicyVersion_immutable"`;
          await tx.workloadPolicyVersion.delete({ where: { id: policy } });
          await tx.$executeRaw`ALTER TABLE "WorkloadPolicyVersion" ENABLE TRIGGER "WorkloadPolicyVersion_immutable"`;
        }
      });
    }
  });
}
