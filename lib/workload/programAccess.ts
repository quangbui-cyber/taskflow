import type { Prisma } from "@prisma/client";
import { requireWorkloadPlanningActor } from "./access";
import { lockWorkloadSettingsTx } from "./settings";

export async function lockCurrentPlanningActor(tx: Prisma.TransactionClient, session: { id: string }) {
  const initial = await requireWorkloadPlanningActor(tx, session);
  if (!initial.ok) return initial;
  await lockWorkloadSettingsTx(tx);
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${session.id} FOR SHARE`;
  return requireWorkloadPlanningActor(tx, session);
}
