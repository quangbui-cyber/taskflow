import "server-only";
import { prisma } from "@/lib/prisma";
import { hydrateLinePricingData } from "./pairedDraft";
import { projectQuotation } from "./quotationProjection";
import type { FinanceData } from "./types";

export async function getQuotationExport(projectId: string, quotationId: string, actor: { id: string; role: string }) {
  const [activeActor, project, workspace, ddGrant] = await Promise.all([
    prisma.user.findFirst({ where: { id: actor.id, isActive: true }, select: { role: true } }),
    prisma.project.findUnique({
      where: { id: projectId },
      select: { name: true, members: { where: { userId: actor.id }, select: { userId: true } } },
    }),
    prisma.costFlowWorkspace.findUnique({ where: { projectId }, select: { data: true } }),
    prisma.workflowRoleGrant.findFirst({ where: { userId: actor.id, role: "AC_DD", revokedAt: null }, select: { id: true } }),
  ]);
  if (!activeActor || !project) return null;
  const savedData = workspace?.data ? hydrateLinePricingData(workspace.data as unknown as FinanceData) : undefined;
  const fullAccess = activeActor.role === "ADMIN"
    || Boolean(ddGrant)
    || savedData?.config.accountantId === actor.id
    || project.members.length > 0;
  if (!fullAccess) return null;
  const quotation = savedData?.quotations?.find(q => q.id === quotationId);
  return quotation ? { project: project.name, quotation, customerQuotation: projectQuotation(quotation) } : null;
}
