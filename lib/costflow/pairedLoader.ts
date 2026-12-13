import "server-only";

import { prisma } from "@/lib/prisma";
import { emptyFinance, type FinanceData } from "./types";
import {
  selectPairedWorkspace,
  type PairedFinance,
  type PairedRouteParams,
} from "./pairedReadModel";
import { listCompanySuppliers } from "./supplierReadModel";

type Actor = { id: string; role: string };

export async function loadPairedFinance(
  projectId: string,
  actor: Actor,
  params: PairedRouteParams,
): Promise<{ finance: PairedFinance; resolvedQuotationId?: string } | null> {
  const currentActor = await prisma.user.findFirst({ where: { id: actor.id, isActive: true }, select: { role: true, manager: { select: { isActive: true } } } });
  if (!currentActor || !["ACCOUNT", "ADMIN"].includes(currentActor.role)) return null;
  const [project, workspace, ddGrant] = await Promise.all([
    prisma.project.findUnique({
      where: { id: projectId },
      select: {
        id: true,
        name: true,
        ownerId: true,
        client: { select: { id: true, name: true } },
        members: { where: { userId: actor.id }, select: { userId: true } },
      },
    }),
    prisma.costFlowWorkspace.findUnique({
      where: { projectId },
      select: { data: true, version: true },
    }),
    prisma.workflowRoleGrant.findFirst({
      where: { userId: actor.id, role: "AC_DD", revokedAt: null },
      select: { id: true },
    }),
  ]);
  if (!project || !["ACCOUNT", "ADMIN"].includes(actor.role)) return null;

  const source = workspace?.data
    ? workspace.data as unknown as FinanceData
    : emptyFinance();
  const fullAccess = currentActor.role === "ADMIN"
    || Boolean(ddGrant)
    || source.config.accountantId === actor.id
    || project.members.some(member => member.userId === actor.id);
  if (!fullAccess || source.closed) return null;

  const selection = selectPairedWorkspace(source, actor.id, params);
  if (!selection) return null;

  if (params.headerOnly) {
    return {
      finance: {
        project,
        clients: [],
        suppliers: [],
        fullAccess: true,
        version: workspace?.version ?? 0,
        data: selection.data,
        requests: [],
        files: [],
        evidence: [],
      },
      resolvedQuotationId: selection.resolvedQuotationId,
    };
  }

  const [clients, suppliers, files, evidence, requests] = await Promise.all([
    prisma.client.findMany({
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    listCompanySuppliers(prisma, { includeHistory: false }),
    prisma.projectFile.findMany({
      where: { projectId },
      select: { id: true, name: true, createdAt: true },
      orderBy: { createdAt: "desc" },
    }),
    prisma.costFlowEvidence.findMany({
      where: { projectId },
      select: {
        id: true,
        name: true,
        kind: true,
        requestId: true,
        sha256: true,
        mimeType: true,
      },
    }),
    selection.requestIds.length
      ? prisma.workflowRequest.findMany({
          where: { id: { in: selection.requestIds }, projectId, module: "COSTFLOW" },
          select: { id: true, state: true, creatorId: true },
        })
      : Promise.resolve([]),
  ]);

  // Tên người lập để worksheet báo rõ ai đang giữ nháp IC, thay vì chỉ báo lỗi khi lưu.
  const creatorNames = new Map((await prisma.user.findMany({
    where: { id: { in: [...new Set(requests.map(request => request.creatorId))] } },
    select: { id: true, name: true },
  })).map(user => [user.id, user.name]));
  const configuredApprovers = new Set((await prisma.user.findMany({ where: { id: { in: [source.config.accountantId, source.config.ceoId] }, isActive: true }, select: { id: true } })).map(user => user.id));

  return {
    finance: {
      icSubmissionSetup: { managerReady: currentActor.manager?.isActive === true, accountantReady: configuredApprovers.has(source.config.accountantId), ceoReady: configuredApprovers.has(source.config.ceoId) },
      project,
      clients,
      suppliers,
      fullAccess: true,
      version: workspace?.version ?? 0,
      data: selection.data,
      requests: requests.map(request => ({ ...request, creatorName: creatorNames.get(request.creatorId) ?? "người khác" })),
      files: files.map(file => ({ ...file, createdAt: file.createdAt.toISOString() })),
      evidence,
    },
    resolvedQuotationId: selection.resolvedQuotationId,
  };
}
