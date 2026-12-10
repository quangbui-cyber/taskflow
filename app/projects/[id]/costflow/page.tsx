import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { loadFinance } from "@/lib/costflow/service";
import CostFlowWorkspace from "@/components/costflow-next/CostFlowWorkspace";
import ModuleShell from "@/components/ModuleShell";
import ProjectTabNav from "@/components/ProjectTabNav";
import { prisma } from "@/lib/prisma";
import { financeEnabled, workloadEnabled } from "@/lib/features";
import { projectStatusColor } from "@/lib/types";

export default async function CostFlowPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string; sub?: string }>;
}) {
  const { id } = await params;
  const { tab, sub } = await searchParams;
  const user = await requireUser();
  const finance = await loadFinance(id, user);
  if (!finance) notFound();
  const project = await prisma.project.findUnique({
    where: { id },
    select: { name: true, status: true, category: true, _count: { select: { members: true, files: true } } },
  });
  if (!project) notFound();
  return (
    <ModuleShell user={user} projectId={id}>
      <header className="border-b border-zinc-200 bg-white px-4 pt-3 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: projectStatusColor(project.status) }} />
          <h1 className="truncate text-lg font-semibold text-zinc-950 sm:text-xl">{project.name}</h1>
        </div>
        <div className="mt-2">
          <ProjectTabNav
            projectId={id}
            active="costflow"
            showGantt={workloadEnabled()}
            showFinance={financeEnabled() && project.category === "CLIENT"}
            memberCount={project._count.members}
            fileCount={project._count.files}
          />
        </div>
      </header>
      <CostFlowWorkspace
        initialTab={tab}
        initialSubTab={sub}
        user={user}
        finance={JSON.parse(JSON.stringify(finance))}
      />
    </ModuleShell>
  );
}
