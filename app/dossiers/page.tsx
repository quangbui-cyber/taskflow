import { redirect } from "next/navigation";
import DossierList, { type DossierRow } from "@/components/DossierList";
import HubTabs from "@/components/HubTabs";
import Sidebar from "@/components/Sidebar";
import { requireUser } from "@/lib/auth";
import { dossierFactsSelect, dossierFormOptions, memberProjects, toFacts } from "@/lib/dossierData";
import { canManageDossiers, canViewDossiers, summarizeDossier, todayKey } from "@/lib/dossiers";
import { prisma } from "@/lib/prisma";

export default async function DossiersPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string | string[]; client?: string | string[] }>;
}) {
  const [user, params] = await Promise.all([requireUser(), searchParams]);
  if (!canViewDossiers(user.role)) redirect("/projects");

  const [dossiers, options, projects] = await Promise.all([
    prisma.dossier.findMany({
      select: {
        ...dossierFactsSelect,
        id: true,
        name: true,
        poNumber: true,
        client: { select: { id: true, name: true } },
        owner: { select: { name: true } },
      },
      orderBy: { createdAt: "asc" },
    }),
    dossierFormOptions(),
    memberProjects(user.id),
  ]);

  const today = todayKey();
  const items = dossiers.map((dossier) => ({ dossier, summary: summarizeDossier(toFacts(dossier), today) }));
  const lastPaid = (item: (typeof items)[number]) => item.summary.steps.at(-1)?.doneOn ?? "";
  // Chờ lâu nhất lên trước; hồ sơ đã thu thì tiền về gần nhất lên trước.
  items.sort(
    (a, b) =>
      (b.summary.waitingDays ?? -1) - (a.summary.waitingDays ?? -1) ||
      lastPaid(b).localeCompare(lastPaid(a)) ||
      a.dossier.name.localeCompare(b.dossier.name, "vi")
  );

  const byClient = new Map<string, { id: string; name: string; receivable: number }>();
  for (const { dossier, summary } of items) {
    const entry = byClient.get(dossier.client.id) ?? { ...dossier.client, receivable: 0 };
    entry.receivable += summary.receivable;
    byClient.set(dossier.client.id, entry);
  }

  const rows = items.map(({ dossier, summary }): DossierRow => {
    const invoices = dossier.invoices.flatMap((invoice) => (invoice.number ? [invoice.number] : []));
    return {
      id: dossier.id,
      name: dossier.name,
      client: dossier.client,
      code: dossier.poNumber ?? (invoices.length > 0 ? `HĐ ${invoices.join(", ")}` : ""),
      group: summary.group,
      steps: summary.steps.map(({ key, label, state }) => ({ key, label, state })),
      currentLabel: summary.currentLabel,
      next: summary.next,
      ownerName: dossier.owner?.name ?? null,
      waitingDays: summary.waitingDays,
      expected: summary.expected,
    };
  });

  return (
    <div className="tf-shell">
      <Sidebar user={user} projects={projects} activeSection="dossiers" />
      <main className="tf-main">
        <HubTabs section="dossiers" role={user.role} />
        <div className="tf-page space-y-6">
          <DossierList
            rows={rows}
            totals={{
              receivable: items.reduce((total, item) => total + item.summary.receivable, 0),
              uninvoiced: items.reduce((total, item) => total + item.summary.uninvoiced, 0),
              byClient: [...byClient.values()].filter((client) => client.receivable > 0).sort((a, b) => b.receivable - a.receivable),
            }}
            options={options}
            canImport={canManageDossiers(user.role)}
            initialFilter={String(params.status ?? "")}
            initialClientId={String(params.client ?? "")}
          />
        </div>
      </main>
    </div>
  );
}
