import { notFound } from "next/navigation";
import { requireFeatureUser } from "@/lib/featureAccess";
import { serializeForClient } from "@/lib/costflow/serializeForClient";
import { loadFinance } from "@/lib/costflow/service";
import type { Finance } from "@/components/CostFlowPanel";
import CostFlowWorkspace from "@/components/costflow-next/CostFlowWorkspace";
import ModuleShell, { loadSidebarProjects } from "@/components/ModuleShell";
import ProjectTabNav from "@/components/ProjectTabNav";
import { prisma } from "@/lib/prisma";
import { requireAiProjectRead } from "@/lib/ai/access/resolveAiReadScope";
import { hasFeature } from "@/lib/accountFeatures";
import { financeEnabled } from "@/lib/features";
import { projectStatusColor } from "@/lib/types";

export default async function CostFlowPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string; sub?: string; revisionId?: string }>;
}) {
  const [{ id }, { tab, sub, revisionId }, user] = await Promise.all([
    params,
    searchParams,
    requireFeatureUser("COSTFLOW"),
  ]);
  const [finance, project, sidebarProjects, aiReadable] = await Promise.all([
    loadFinance(id, user),
    prisma.project.findUnique({
      where: { id },
      select: { name: true, status: true, category: true, _count: { select: { members: true, files: true } } },
    }),
    loadSidebarProjects(user.id),
    requireAiProjectRead(user.id, id).then(() => true, () => false),
  ]);
  if (!finance || !project) notFound();
  const showAi = finance.fullAccess && aiReadable && hasFeature(user, "AI");
  return (
    <ModuleShell user={user} projectId={id} projects={sidebarProjects}>
      <header className="border-b border-zinc-200 bg-white px-4 pt-3 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: projectStatusColor(project.status) }} />
          <h1 className="truncate text-lg font-semibold text-zinc-950 sm:text-xl">{project.name}</h1>
        </div>
        <div className="mt-2">
          <ProjectTabNav
            projectId={id}
            active="costflow"
            showGantt={hasFeature(user, "WORKLOAD")}
            showCostflow
            showFinance={financeEnabled() && project.category === "CLIENT"}
            memberCount={project._count.members}
            fileCount={project._count.files}
            showAi={showAi}
          />
        </div>
      </header>
      <CostFlowWorkspace
        initialTab={tab}
        initialSubTab={sub}
        initialRevisionId={revisionId}
        user={user}
        finance={serializeForClient(finance) as unknown as Finance}
      />
    </ModuleShell>
  );
}
