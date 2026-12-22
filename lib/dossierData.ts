import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { DossierFormOptions } from "@/components/DossierFormDialog";
import { dateToKey, isDossierProcess, type DossierFacts, type DossierProcess } from "@/lib/dossiers";

/** Phần dữ liệu cần để tính trạng thái một hồ sơ. */
export const dossierFactsSelect = {
  process: true,
  amount: true,
  eventEnd: true,
  blocker: true,
  cancelledAt: true,
  milestones: { select: { step: true, doneOn: true } },
  invoices: { select: { id: true, number: true, issuedOn: true, amount: true }, orderBy: [{ issuedOn: "asc" }, { createdAt: "asc" }] },
  receipts: { select: { id: true, receivedOn: true, amount: true }, orderBy: [{ receivedOn: "asc" }, { createdAt: "asc" }] },
} satisfies Prisma.DossierSelect;

type Money = { toString(): string };
type FactsRow = {
  process: string;
  amount: Money | null;
  eventEnd: Date | null;
  blocker: string | null;
  cancelledAt: Date | null;
  milestones: { step: string; doneOn: Date | null }[];
  invoices: { issuedOn: Date | null; amount: Money }[];
  receipts: { receivedOn: Date | null; amount: Money }[];
};

export const toNumber = (value: Money | null) => (value === null ? null : Number(value));
export const toProcess = (value: string): DossierProcess => (isDossierProcess(value) ? value : "CONTRACT");

export function toFacts(row: FactsRow): DossierFacts {
  return {
    process: toProcess(row.process),
    amount: toNumber(row.amount),
    eventEnd: dateToKey(row.eventEnd),
    blocker: row.blocker,
    cancelled: row.cancelledAt !== null,
    milestones: row.milestones.map((item) => ({ step: item.step, doneOn: dateToKey(item.doneOn) })),
    invoices: row.invoices.map((item) => ({ issuedOn: dateToKey(item.issuedOn), amount: Number(item.amount) })),
    receipts: row.receipts.map((item) => ({ receivedOn: dateToKey(item.receivedOn), amount: Number(item.amount) })),
  };
}

/** Danh sách chọn trong form hồ sơ. */
export async function dossierFormOptions(): Promise<DossierFormOptions> {
  const [clients, people, projects, used] = await Promise.all([
    prisma.client.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
    prisma.user.findMany({ where: { isActive: true, deletedAt: null }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    prisma.project.findMany({ where: { category: "CLIENT" }, select: { id: true, name: true }, orderBy: { createdAt: "desc" } }),
    prisma.dossier.findMany({
      distinct: ["clientId", "process", "eventName"],
      select: { clientId: true, process: true, eventName: true },
      orderBy: { createdAt: "desc" },
    }),
  ]);
  const processOf = new Map([...used].reverse().map((item) => [item.clientId, toProcess(item.process)]));
  return {
    clients: clients.map((client) => ({ ...client, process: processOf.get(client.id) ?? null })),
    people,
    projects,
    events: [...new Set(used.flatMap((item) => (item.eventName ? [item.eventName] : [])))],
  };
}

/** Dự án của người đang xem, cho menu dự án trên điện thoại (Sidebar). */
export function memberProjects(userId: string) {
  return prisma.project.findMany({
    where: { members: { some: { userId } } },
    select: {
      id: true,
      name: true,
      color: true,
      status: true,
      category: true,
      responsibleTeam: { select: { id: true, name: true } },
      responsibleGroup: { select: { id: true, name: true } },
      account: { select: { team: { select: { id: true, name: true } } } },
    },
    orderBy: { createdAt: "desc" },
  });
}
