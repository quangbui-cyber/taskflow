import "server-only";
import type { ReactNode } from "react";
import Sidebar from "@/components/Sidebar";
import HubTabs from "@/components/HubTabs";
import { prisma } from "@/lib/prisma";
import type { requireUser } from "@/lib/auth";

export function loadSidebarProjects(userId: string) {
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

export type SidebarProjectItem = Awaited<ReturnType<typeof loadSidebarProjects>>[number];

/** Same membership-scoped navigation as the existing project/task screens. */
export default async function ModuleShell({ user, projectId, workflow = false, suppliers = false, ai = false, projects: preloadedProjects, children }: {
  user: Awaited<ReturnType<typeof requireUser>>;
  projectId?: string;
  workflow?: boolean;
  suppliers?: boolean;
  ai?: boolean;
  projects?: SidebarProjectItem[];
  children: ReactNode;
}) {
  const projects = preloadedProjects ?? await loadSidebarProjects(user.id);
  return <div className="tf-shell">
    <Sidebar user={user} projects={projects} activeProjectId={projectId} activeSection={suppliers ? "suppliers" : workflow ? "workflow" : ai ? "ai" : "home"} />
    <main className="tf-main tf-module-main">
      {!projectId && (workflow || suppliers) && <HubTabs section={suppliers ? "suppliers" : "workflow"} role={user.role} />}
      {children}
    </main>
  </div>;
}
