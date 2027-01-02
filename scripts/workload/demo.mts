import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Prisma } from "@prisma/client";
import { recordNewTaskRevisionsTx } from "../../lib/workload/revisionBootstrap";
import { addDays, todayVN } from "../../lib/workload/timelineDates";
import { withWorkloadSupportFixture } from "../../tests/helpers/workloadSupportFixture";
import { assertWorkloadDatabaseIdentity, redactWorkloadDatabaseCredentials } from "../../tests/helpers/workloadTestDb";

async function setupDemo(tx: Prisma.TransactionClient, base: {
  programId: string; projectId: string; admin: string; lead: string; helper: string; reviewer: string; ids: string[];
}) {
  await assertWorkloadDatabaseIdentity(tx);
  const [managerA, managerB, coordinator, adWithoutGrant, crmLimited] = await Promise.all(
    (["ACCOUNT", "ACCOUNT", "USER", "ACCOUNT", "USER"] as const).map(async (role, index) => {
      const id = randomUUID();
      await tx.user.create({ data: { id, role, email: id + "@test.invalid", passwordHash: "unused",
        name: ["Manager A", "Manager B", "Coordinator", "AD without grant", "CRM limited"][index] } });
      return id;
    }),
  );
  const today = todayVN();
  const second = await tx.project.create({ data: { name: "Workload demo B", ownerId: base.admin } });
  const other = await tx.workloadProgram.create({ data: { canonicalKey: "demo:" + randomUUID() } });
  await tx.sourceBinding.create({ data: { programId: other.id, kind: "PROJECT", sourceId: second.id,
    phase: "DELIVERY", layer: "CONFIRMED", effectiveFrom: new Date(today) } });
  await tx.projectMember.createMany({ data: [
    ...[managerA, coordinator].map((userId) => ({ projectId: base.projectId, userId })),
    ...[managerA, managerB, base.helper].map((userId) => ({ projectId: second.id, userId })),
  ] });
  await tx.workloadProgramCoordinator.createMany({ data: [
    { programId: base.programId, userId: managerA }, { programId: base.programId, userId: coordinator },
    { programId: other.id, userId: managerB },
  ] });
  const taskB = await tx.task.create({ data: { title: "Workload demo B task", projectId: second.id, assigneeId: base.helper, creatorId: base.admin } });
  await recordNewTaskRevisionsTx(tx, [taskB]);
  await tx.taskParticipation.create({ data: {
    taskId: base.ids[0], liveTaskId: base.ids[0], role: "SUPPORT", intensity: "LIGHT", userId: base.helper,
  } });
  const client = await tx.client.create({ data: { name: "Workload demo client" } });
  const alias = await tx.opportunity.create({ data: { clientId: client.id, name: "Workload demo alias",
    stage: "BIDDING", programTypeCode: "MICE", expectedYear: Number(today.slice(0, 4)),
    demandSignal: "Fixture", source: "OTHER" } });
  const aliasEnds = addDays(today, -1);
  await tx.sourceBinding.create({ data: { programId: base.programId, kind: "OPPORTUNITY", sourceId: alias.id, phase: "BIDDING",
    layer: "BIDDING", effectiveFrom: new Date(addDays(today, -7)), effectiveTo: new Date(aliasEnds) } });
  return { ...base, managerA, managerB, coordinator, adWithoutGrant, crmLimited, programB: other.id, projectB: second.id,
    taskA: base.ids[0], quickTask: base.ids[1], taskB: taskB.id, opportunityAlias: alias.id };
}

export async function withWorkloadDemo<T>(run: (tx: Prisma.TransactionClient, demo: Awaited<ReturnType<typeof setupDemo>>) => Promise<T>) {
  return withWorkloadSupportFixture(async (base) => {
    const rollback = new Error("Rollback Workload demo");
    let output: { value: T } | undefined;
    try {
      await base.db.$transaction(async (tx) => {
        output = { value: await run(tx, await setupDemo(tx, base)) };
        throw rollback;
      }, { timeout: 45_000 });
    } catch (error) {
      if (error !== rollback || !output) throw error;
      return output.value;
    }
    throw new Error("Demo transaction did not roll back");
  });
}

async function main() {
  try {
    if (process.argv.length !== 2) throw new Error("Usage: node --import tsx scripts/workload/demo.mts");
    if (!process.env.WORKLOAD_TEST_DATABASE_URL) process.loadEnvFile(".codex-tmp/workload-test.env");
    const report = await withWorkloadDemo(async (tx, f) => ({
      users: await tx.user.count({ where: { id: { in: [
        f.admin, f.managerA, f.managerB, f.coordinator, f.helper, f.lead, f.adWithoutGrant, f.crmLimited,
      ] } } }),
      programs: await tx.workloadProgram.count({ where: { id: { in: [f.programId, f.programB] } } }),
      sourceAliases: await tx.sourceBinding.count({ where: { sourceId: f.opportunityAlias } }),
      tasks: await tx.task.count({ where: { id: { in: [f.taskA, f.taskB, f.quickTask] } } }),
    }));
    console.log(JSON.stringify({ ...report, rolledBack: true }));
  } catch (error) {
    console.error(redactWorkloadDatabaseCredentials(error instanceof Error ? error.message : "Workload demo failed",
      process.env.WORKLOAD_TEST_DATABASE_URL));
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) void main();
