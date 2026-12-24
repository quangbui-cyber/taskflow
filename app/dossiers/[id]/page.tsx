import { notFound, redirect } from "next/navigation";
import DossierDetail from "@/components/DossierDetail";
import HubTabs from "@/components/HubTabs";
import Sidebar from "@/components/Sidebar";
import { requireUser } from "@/lib/auth";
import { dossierFactsSelect, dossierFormOptions, memberProjects, toFacts, toNumber, toProcess } from "@/lib/dossierData";
import { canManageDossiers, canViewDossiers, dateToKey, summarizeDossier, todayKey } from "@/lib/dossiers";
import { prisma } from "@/lib/prisma";

export default async function DossierPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ status?: string | string[]; client?: string | string[] }>;
}) {
  const [user, { id }, filters] = await Promise.all([requireUser(), params, searchParams]);
  if (!canViewDossiers(user.role)) redirect("/projects");

  const [dossier, options, projects] = await Promise.all([
    prisma.dossier.findUnique({
      where: { id },
      select: {
        ...dossierFactsSelect,
        id: true,
        name: true,
        clientId: true,
        projectId: true,
        ownerId: true,
        clientContact: true,
        eventName: true,
        eventStart: true,
        poNumber: true,
        netAmount: true,
        vatAmount: true,
        driveFolderUrl: true,
        note: true,
        client: { select: { name: true } },
        owner: { select: { name: true } },
        project: { select: { id: true, name: true } },
        files: { select: { id: true, step: true, name: true, url: true }, orderBy: { createdAt: "asc" } },
      },
    }),
    dossierFormOptions(),
    memberProjects(user.id),
  ]);
  if (!dossier) notFound();

  const today = todayKey();
  const siblings = dossier.eventName
    ? await prisma.dossier.findMany({
        where: { clientId: dossier.clientId, eventName: dossier.eventName, cancelledAt: null },
        select: { ...dossierFactsSelect, id: true, name: true },
        orderBy: { createdAt: "asc" },
      })
    : [];

  const back = new URLSearchParams();
  if (filters.status) back.set("status", String(filters.status));
  if (filters.client) back.set("client", String(filters.client));
  const suffix = back.size > 0 ? `?${back}` : "";

  return (
    <div className="tf-shell">
      <Sidebar user={user} projects={projects} activeSection="dossiers" />
      <main className="tf-main">
        <HubTabs section="dossiers" role={user.role} />
        <div className="tf-page">
          <DossierDetail
            key={dossier.id}
            dossier={{
              id: dossier.id,
              name: dossier.name,
              process: toProcess(dossier.process),
              clientId: dossier.clientId,
              projectId: dossier.projectId,
              ownerId: dossier.ownerId,
              clientContact: dossier.clientContact,
              eventName: dossier.eventName,
              eventStart: dateToKey(dossier.eventStart),
              eventEnd: dateToKey(dossier.eventEnd),
              poNumber: dossier.poNumber,
              netAmount: toNumber(dossier.netAmount),
              vatAmount: toNumber(dossier.vatAmount),
              amount: toNumber(dossier.amount),
              driveFolderUrl: dossier.driveFolderUrl,
              blocker: dossier.blocker,
              note: dossier.note,
            }}
            cancelled={dossier.cancelledAt !== null}
            clientName={dossier.client.name}
            ownerName={dossier.owner?.name ?? null}
            project={dossier.project}
            summary={summarizeDossier(toFacts(dossier), today)}
            invoices={dossier.invoices.map((item) => ({
              id: item.id,
              number: item.number,
              date: dateToKey(item.issuedOn),
              amount: Number(item.amount),
            }))}
            receipts={dossier.receipts.map((item) => ({ id: item.id, date: dateToKey(item.receivedOn), amount: Number(item.amount) }))}
            files={dossier.files}
            siblings={siblings.map((item) => {
              const summary = summarizeDossier(toFacts(item), today);
              return { id: item.id, name: item.name, expected: summary.expected, next: summary.next };
            })}
            options={options}
            canDelete={canManageDossiers(user.role)}
            today={today}
            listSuffix={suffix}
          />
        </div>
      </main>
    </div>
  );
}
