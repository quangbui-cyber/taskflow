"use server";

import { externalTaskNeedsReassignment, hasOpenExternalAssignment } from "@/lib/workload/taskExecutionParty";
import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { queueChatMemberSync } from "@/lib/projectChatSync";
import {
  driveFolderKeys,
  pushPendingFiles,
  queueDrivePush,
  queueDriveSharingSync,
  renameDriveFolderSafe,
  trashProjectFolderSafe,
} from "@/lib/driveStorage";
import { after } from "next/server";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { canCreateProjects, canViewRevenue, getMembership, requireUser } from "@/lib/auth";
import { readProjectBusinessFields } from "@/lib/projectPolicy";
import { FINANCE_APPROVER_ROLES, readFinanceApprovers } from "@/lib/financePolicy";
import { readProjectResponsibility, type ProjectResponsibility } from "@/lib/projectResponsibility";
import { readProjectUpload } from "@/lib/projectFiles";
import { parsePurchaseOrderPdf } from "@/lib/purchaseOrderPdf";
import { projectStatusColor, type ProjectCategory } from "@/lib/types";
import { loadProgramTypes, isActiveProgramType } from "@/lib/programTypes";
import { loadProjectCreationContext } from "@/lib/crm/projectCreationContext";
import { checkProjectCreation, checkProjectCategoryChange, checkProjectStatusChange } from "@/lib/crm/projectCreation";
import { crmAllowed } from "@/lib/crm/access";
import { loadCrmActor } from "@/lib/crm/actor";
import { parseVnDateKey } from "@/lib/crm/opportunityInput";
import { linkPurchaseOrderProjectTx } from "@/lib/crm/purchaseOrderLink";
import { handOverOpportunityDrive } from "@/lib/crm/opportunityDrive";

export type ActionState = { error?: string; success?: string };

const PROJECT_STATUS_KEYS = [
  "BIDDING",
  "ON_PROCESS",
  "PENDING",
  "DONE",
  "CANCEL",
  "FAIL",
];

class PurchaseOrderLinkError extends Error {}


/** "yyyy-MM-dd" → nửa đêm giờ VN; "" → null; sai định dạng → undefined */
function parseExecutionDate(raw: string): Date | null | undefined {
  if (!raw) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return undefined;
  const date = new Date(`${raw}T00:00:00+07:00`);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

async function parseExecutionFields(formData: FormData, category: ProjectCategory, existingType?: string): Promise<
  | { error: string }
  | { type: string; executionStartAt: Date | null; executionEndAt: Date | null }> {
  const type = category === "INTERNAL" ? "OTHER" : String(formData.get("type") ?? "OTHER");
  if (type !== existingType && !isActiveProgramType(await loadProgramTypes(prisma, { activeOnly: true }), type)) {
    return { error: "Loại chương trình không hợp lệ." };
  }
  const executionStartAt = parseExecutionDate(
    String(formData.get("executionStartAt") ?? "")
  );
  const executionEndAt = parseExecutionDate(
    String(formData.get("executionEndAt") ?? "")
  );
  if (executionStartAt === undefined || executionEndAt === undefined) {
    return { error: "Ngày thực hiện không hợp lệ." };
  }
  if (executionEndAt && !executionStartAt) {
    return { error: "Hãy điền ngày bắt đầu trước khi điền ngày kết thúc." };
  }
  if (executionStartAt && executionEndAt && executionEndAt < executionStartAt) {
    return { error: "Ngày kết thúc phải từ ngày bắt đầu trở đi." };
  }
  return { type, executionStartAt, executionEndAt };
}

async function findValidAccount(accountId: string | null) {
  if (!accountId) return null;
  return prisma.account.findFirst({
    where: {
      id: accountId,
      user: { isActive: true, role: { in: ["ADMIN", "ACCOUNT"] } },
    },
    select: { id: true, userId: true, teamId: true },
  });
}

async function findValidClient(clientId: string | null) {
  if (!clientId) return null;
  return prisma.client.findUnique({
    where: { id: clientId },
    select: { id: true },
  });
}

/** Người duyệt IC/AC phải là Admin hoặc Account đang hoạt động. */
async function invalidFinanceApprover(ids: (string | null)[]) {
  const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (wanted.length === 0) return false;
  const found = await prisma.user.count({
    where: {
      id: { in: wanted },
      isActive: true,
      deletedAt: null,
      role: { in: [...FINANCE_APPROVER_ROLES] },
    },
  });
  return found !== wanted.length;
}

async function validateResponsibility(assignment: ProjectResponsibility) {
  const exists = assignment.responsibleTeamId
    ? await prisma.salesTeam.findUnique({
        where: { id: assignment.responsibleTeamId },
        select: { id: true },
      })
    : assignment.responsibleGroupId
      ? await prisma.memberGroup.findUnique({
          where: { id: assignment.responsibleGroupId },
          select: { id: true },
        })
      : true;
  return exists ? null : { error: "Team/phòng ban không còn tồn tại. Vui lòng chọn lại." };
}

export async function createProject(
  _prev: ActionState,
  formData: FormData
): Promise<ActionState> {
  const user = await requireUser();
  if (!canCreateProjects(user.role)) {
    return { error: "Bạn không có quyền tạo dự án." };
  }
  const name = String(formData.get("name") ?? "").trim();
  const description = String(formData.get("description") ?? "").trim();
  const business = readProjectBusinessFields(formData, user.role);
  if ("error" in business) return business;
  const { category, revenue, clientId, accountId } = business;
  const projectSource = String(formData.get("projectSource") ?? "");
  const sourceOpportunityId = (await crmAllowed(user)) ? String(formData.get("sourceOpportunityId") ?? "").trim() : "";
  if (sourceOpportunityId.length > 40) return { error: "Thông tin Cơ hội không hợp lệ." };
  if (sourceOpportunityId && projectSource !== "JABIL_PO") return { error: "Chỉ gắn Cơ hội nguồn khi tạo dự án từ PO." };
  const purchaseOrderDate = sourceOpportunityId ? parseVnDateKey(formData.get("purchaseOrderDate")) : null;
  if (sourceOpportunityId && !purchaseOrderDate) return { error: "Nhập ngày PO." };
  let purchaseOrderNumber: string | null = null;
  let projectFile: Awaited<ReturnType<typeof readProjectUpload>> = null;

  if (!name) return { error: "Tên project không được để trống." };
  const assignment = readProjectResponsibility(formData, undefined, category);
  if ("error" in assignment) return assignment;
  const assignmentError = await validateResponsibility(assignment);
  if (assignmentError) return assignmentError;
  const execution = await parseExecutionFields(formData, category);
  if ("error" in execution) return execution;
  try {
    projectFile = category === "CLIENT"
      ? await readProjectUpload(formData.get("projectFile"))
      : null;
  } catch (error) {
    return {
      error:
        error instanceof Error ? error.message : "Tài liệu PO không hợp lệ.",
    };
  }
  if (projectSource === "JABIL_PO") {
    if (!projectFile || projectFile.mimeType !== "application/pdf") {
      return { error: "Vui lòng tải lại file PO PDF trước khi tạo dự án." };
    }
    try {
      const purchaseOrder = await parsePurchaseOrderPdf(projectFile.data);
      purchaseOrderNumber = purchaseOrder.poNumber || null;
    } catch (error) {
      return {
        error:
          error instanceof Error ? error.message : "Tài liệu PO không hợp lệ.",
      };
    }
    if (!purchaseOrderNumber) {
      return {
        error:
          "Không nhận diện được số PO. Vui lòng kiểm tra lại file trước khi tạo dự án.",
      };
    }
  }
  const [account, client] = await Promise.all([
    findValidAccount(accountId),
    findValidClient(clientId),
  ]);
  if (accountId && !account) {
    return { error: "Hãy chọn Account đang hoạt động, đã liên kết tài khoản và Team kinh doanh." };
  }
  if (clientId && !client) {
    return { error: "Client không còn tồn tại. Vui lòng chọn lại." };
  }
  if (purchaseOrderNumber) {
    const existingProject = await prisma.project.findUnique({
      where: { purchaseOrderNumber },
      select: { name: true },
    });
    if (existingProject) {
      return {
        error: `PO ${purchaseOrderNumber} đã được dùng để tạo dự án "${existingProject.name}". Không thể tạo thêm dự án trùng PO.`,
      };
    }
  }
  const initialMembers = [{ userId: user.id, role: "owner" }];
  if (account?.userId && account.userId !== user.id) {
    initialMembers.push({ userId: account.userId, role: "member" });
  }
  const creationContext = await loadProjectCreationContext(prisma, user.id);
  const creation = checkProjectCreation(creationContext, {
    category, accountTeamId: account?.teamId ?? null,
    isPurchaseOrderImport: projectSource === "JABIL_PO" && projectFile?.mimeType === "application/pdf",
  });
  if ("error" in creation) return creation;
  const { initialStatus } = creation;
  let project;
  try {
    const data: Prisma.ProjectUncheckedCreateInput = {
        name,
        description: description || null,
        category,
        ...assignment,
        purchaseOrderNumber,
        color: projectStatusColor(initialStatus),
        status: initialStatus,
        type: execution.type,
        executionStartAt: execution.executionStartAt,
        executionEndAt: execution.executionEndAt,
        onProcessAt: initialStatus === "ON_PROCESS" ? new Date() : null,
        revenue,
        clientId,
        accountId,
        ownerId: user.id,
        members: { create: initialMembers },
        files: projectFile
          ? {
              create: {
                uploaderId: user.id,
                name: projectFile.name,
                mimeType: projectFile.mimeType,
                size: projectFile.size,
                data: projectFile.data,
              },
            }
          : undefined,
    };
    if (sourceOpportunityId && purchaseOrderDate) {
      const actor = { ...await loadCrmActor(user), name: user.name };
      project = await prisma.$transaction(async (tx) => {
        const created = await tx.project.create({ data });
        const result = await linkPurchaseOrderProjectTx(tx, actor, { opportunityId: sourceOpportunityId, projectId: created.id, contractValue: revenue, purchaseOrderNumber: purchaseOrderNumber!, wonAt: purchaseOrderDate, now: new Date() });
        if ("error" in result) throw new PurchaseOrderLinkError(result.error);
        return created;
      }, { timeout: 15000 });
    } else {
      project = await prisma.project.create({ data });
    }
  } catch (error) {
    if (error instanceof PurchaseOrderLinkError) return { error: error.message };
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      if (Array.isArray(error.meta?.target) && error.meta.target.includes("sourceOpportunityId")) return { error: "Cơ hội này đã có Project." };
      return {
        error: `PO ${purchaseOrderNumber} đã tồn tại. Không thể tạo thêm dự án trùng PO.`,
      };
    }
    throw error;
  }

  if (sourceOpportunityId) {
    const projectId = project.id;
    // Reuse the Opportunity folders before uploading the PO and any pending files.
    after(async () => {
      await handOverOpportunityDrive(sourceOpportunityId, projectId);
      await pushPendingFiles({ projectId });
    });
    revalidatePath("/crm");
    revalidatePath("/crm/opportunities");
    revalidatePath(`/crm/opportunities/${sourceOpportunityId}`);
  } else if (projectFile) queueDrivePush(project.id);
  revalidatePath("/", "layout");
  redirect(`/projects/${project.id}`);
}

/** Sửa thông tin chung của project — chỉ chủ project hoặc admin */
export async function updateProject(
  _prev: ActionState,
  formData: FormData
): Promise<ActionState> {
  const user = await requireUser();
  const projectId = String(formData.get("projectId") ?? "");
  const name = String(formData.get("name") ?? "").trim();
  const description = String(formData.get("description") ?? "").trim();

  const project = await prisma.project.findUnique({
    where: { id: projectId },
  });
  if (!project) return { error: "Project không tồn tại." };
  if (project.ownerId !== user.id && user.role !== "ADMIN") {
    return { error: "Chỉ chủ project hoặc admin mới được sửa." };
  }
  if (!name) return { error: "Tên project không được để trống." };
  const business = readProjectBusinessFields(formData, user.role, project);
  if ("error" in business) return business;
  const { category, revenue, clientId, accountId } = business;
  const assignment = readProjectResponsibility(formData, project, category);
  if ("error" in assignment) return assignment;
  const assignmentError = await validateResponsibility(assignment);
  if (assignmentError) return assignmentError;
  const approvers = readFinanceApprovers(formData, user.role, category, project);
  if ("error" in approvers) return approvers;
  const approversChanged =
    approvers.icApproverId !== project.icApproverId ||
    approvers.acApproverId !== project.acApproverId;
  if (
    approversChanged &&
    (await invalidFinanceApprover([approvers.icApproverId, approvers.acApproverId]))
  ) {
    return { error: "Người duyệt IC/AC phải là Admin hoặc Account đang hoạt động." };
  }
  const execution = await parseExecutionFields(formData, category, project.type);
  if ("error" in execution) return execution;
  const [account, client] = await Promise.all([
    findValidAccount(accountId),
    findValidClient(clientId),
  ]);
  if (accountId && !account) {
    return { error: "Hãy chọn Account đang hoạt động, đã liên kết tài khoản và Team kinh doanh." };
  }
  if (clientId && !client) {
    return { error: "Client không còn tồn tại. Vui lòng chọn lại." };
  }
  if (project.category === "INTERNAL" && category === "CLIENT") {
    const creationContext = await loadProjectCreationContext(prisma, user.id);
    const change = checkProjectCategoryChange(creationContext, { from: "INTERNAL", to: category, accountTeamId: account?.teamId ?? null });
    if ("error" in change) return change;
  }
  await prisma.$transaction(async (tx) => {
    await tx.project.update({
      where: { id: projectId },
      data: {
        name,
        description: description || null,
        category,
        ...assignment,
        type: execution.type,
        executionStartAt: execution.executionStartAt,
        executionEndAt: execution.executionEndAt,
        revenue: canViewRevenue(user.role) ? revenue : undefined,
        clientId,
        accountId,
        icApproverId: approvers.icApproverId,
        acApproverId: approvers.acApproverId,
      },
    });
    // Account và người duyệt cần mở được dự án, nên tự thêm họ làm thành viên.
    const memberIds = new Set(
      [account?.userId, approvers.icApproverId, approvers.acApproverId].filter(
        (id): id is string => Boolean(id),
      ),
    );
    for (const userId of memberIds) {
      await tx.projectMember.upsert({
        where: { projectId_userId: { projectId, userId } },
        create: { projectId, userId },
        update: {},
      });
    }
  });

  after(() => renameDriveFolderSafe(driveFolderKeys.project(projectId), name));
  queueDriveSharingSync(projectId);
  revalidatePath("/", "layout");
  revalidatePath(`/projects/${projectId}`);
  revalidatePath("/revenue");
  return {};
}

/** Đổi nhanh trạng thái project từ thanh thông tin đầu trang. */
export async function updateProjectStatus(
  projectId: string,
  status: string
): Promise<ActionState> {
  const user = await requireUser();
  if (!PROJECT_STATUS_KEYS.includes(status)) {
    return { error: "Tình trạng không hợp lệ." };
  }

  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: {
      ownerId: true,
      status: true,
      onProcessAt: true,
      completedAt: true,
      sourceOpportunityId: true,
    },
  });
  if (!project) return { error: "Project không tồn tại." };
  if (project.ownerId !== user.id && user.role !== "ADMIN") {
    return { error: "Chỉ chủ project hoặc admin mới được đổi trạng thái." };
  }

  const creationContext = await loadProjectCreationContext(prisma, user.id);
  const change = checkProjectStatusChange(creationContext, { from: project.status, to: status, hasSourceOpportunity: Boolean(project.sourceOpportunityId) });
  if ("error" in change) return change;

  await prisma.project.update({
    where: { id: projectId },
    data: {
      status,
      color: projectStatusColor(status),
      onProcessAt:
        status === "ON_PROCESS" || status === "DONE"
          ? (project.onProcessAt ?? new Date())
          : project.onProcessAt,
      completedAt:
        status === "DONE"
          ? project.status === "DONE"
            ? (project.completedAt ?? new Date())
            : new Date()
          : null,
    },
  });

  revalidatePath("/");
  revalidatePath(`/projects/${projectId}`);
  revalidatePath("/revenue");
  revalidatePath("/team");
  return { success: "Đã cập nhật trạng thái dự án." };
}

export async function deleteProject(projectId: string) {
  const user = await requireUser();
  const project = await prisma.project.findUnique({
    where: { id: projectId },
  });
  if (!project || project.ownerId !== user.id) {
    return { error: "Chỉ chủ project mới được xoá." };
  }
  if (await prisma.costFlowWorkspace.findUnique({ where: { projectId }, select: { projectId: true } })) {
    return { error: "Không thể xoá project có hồ sơ hoặc lịch sử CostFlow." };
  }
  const taskIds = (await prisma.task.findMany({ where: { projectId }, select: { id: true } })).map((task) => task.id);
  try {
    await prisma.project.delete({ where: { id: projectId } });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") {
      return { error: "Project có lịch sử được bảo vệ, không thể xoá." };
    }
    throw error;
  }
  // Thư mục dự án trên Drive vào thùng rác (khôi phục được 30 ngày).
  after(() => trashProjectFolderSafe(projectId, taskIds));
  revalidatePath("/");
  redirect("/");
}

export async function addMember(
  _prev: ActionState,
  formData: FormData
): Promise<ActionState> {
  const user = await requireUser();
  const projectId = String(formData.get("projectId") ?? "");
  const inviteeId = String(formData.get("inviteeId") ?? "").trim();
  const email = String(formData.get("email") ?? "")
    .trim()
    .toLowerCase();

  const membership = await getMembership(projectId, user.id);
  if (!membership) return { error: "Bạn không thuộc project này." };

  const invitee = inviteeId
    ? await prisma.user.findUnique({ where: { id: inviteeId } })
    : await prisma.user.findUnique({ where: { email } });
  if (!invitee) {
    return {
      error:
        "Không tìm thấy người dùng này. Họ cần có tài khoản trước khi được thêm vào project.",
    };
  }
  if (!invitee.isActive) {
    return { error: "Tài khoản này đã bị vô hiệu hóa và không thể thêm vào dự án." };
  }

  const existing = await getMembership(projectId, invitee.id);
  if (existing) return { error: "Người này đã là thành viên." };

  await prisma.projectMember.create({
    data: { projectId, userId: invitee.id, role: "member" },
  });
  queueChatMemberSync(projectId, [invitee.id]);
  queueDriveSharingSync(projectId);

  revalidatePath(`/projects/${projectId}`);
  return {};
}

export async function addMembers(
  projectId: string,
  inviteeIds: string[]
): Promise<ActionState> {
  const user = await requireUser();
  const membership = await getMembership(projectId, user.id);
  if (!membership) return { error: "Bạn không thuộc project này." };

  const uniqueIds = [...new Set(inviteeIds.map((id) => id.trim()).filter(Boolean))];
  if (uniqueIds.length === 0) return { error: "Hãy chọn ít nhất một thành viên." };
  if (uniqueIds.length > 100) return { error: "Chỉ có thể thêm tối đa 100 người mỗi lần." };

  const invitees = await prisma.user.findMany({
    where: { id: { in: uniqueIds }, isActive: true },
    select: { id: true },
  });
  if (invitees.length !== uniqueIds.length) {
    return { error: "Có tài khoản không tồn tại hoặc đã bị vô hiệu hóa. Hãy tải lại và chọn lại." };
  }

  const existingMembers = await prisma.projectMember.findMany({
    where: { projectId, userId: { in: uniqueIds } },
    select: { userId: true },
  });
  const existingIds = new Set(existingMembers.map((member) => member.userId));
  const newMemberIds = uniqueIds.filter((id) => !existingIds.has(id));
  if (newMemberIds.length === 0) return { error: "Những người đã chọn đều ở trong project." };

  await prisma.projectMember.createMany({
    data: newMemberIds.map((userId) => ({ projectId, userId, role: "member" })),
    skipDuplicates: true,
  });
  queueChatMemberSync(projectId, newMemberIds);
  queueDriveSharingSync(projectId);

  revalidatePath(`/projects/${projectId}`);
  return { success: `Đã thêm ${newMemberIds.length} thành viên vào project.` };
}

export async function addMemberGroup(
  projectId: string,
  groupId: string
): Promise<ActionState> {
  const user = await requireUser();
  const membership = await getMembership(projectId, user.id);
  if (!membership) return { error: "Bạn không thuộc project này." };

  const group = await prisma.memberGroup.findUnique({
    where: { id: groupId },
    select: {
      name: true,
      members: {
        where: { user: { isActive: true } },
        select: { userId: true },
      },
    },
  });
  if (!group) return { error: "Nhóm không tồn tại." };
  if (group.members.length === 0) return { error: "Nhóm chưa có thành viên." };

  const memberIds = group.members.map((member) => member.userId);
  const existingMembers = await prisma.projectMember.findMany({
    where: { projectId, userId: { in: memberIds } },
    select: { userId: true },
  });
  const existingIds = new Set(existingMembers.map((member) => member.userId));
  const newMemberIds = memberIds.filter((userId) => !existingIds.has(userId));

  if (newMemberIds.length === 0) {
    return { error: `Tất cả thành viên nhóm "${group.name}" đã có trong project.` };
  }

  await prisma.projectMember.createMany({
    data: newMemberIds.map((userId) => ({
      projectId,
      userId,
      role: "member",
    })),
    skipDuplicates: true,
  });
  queueChatMemberSync(projectId, newMemberIds);
  queueDriveSharingSync(projectId);

  revalidatePath(`/projects/${projectId}`);
  return {
    success: `Đã thêm ${newMemberIds.length} người từ nhóm "${group.name}".`,
  };
}

export async function removeMember(projectId: string, memberUserId: string) {
  const user = await requireUser();
  const project = await prisma.project.findUnique({
    where: { id: projectId },
  });
  if (!project) return;
  // Chủ project được xoá người khác; thành viên được tự rời
  if (project.ownerId !== user.id && user.id !== memberUserId) return;
  if (memberUserId === project.ownerId) return; // không xoá được chủ project

  const removed = await prisma.$transaction(async (tx) => {
    if (await hasOpenExternalAssignment(tx, memberUserId, projectId)) return false;
    const projectTasks = await tx.task.findMany({
      where: { projectId },
      select: { id: true },
    });
    const taskIds = projectTasks.map((task) => task.id);

    await tx.task.updateMany({
      where: { projectId, assigneeId: memberUserId, executionParty: "COMPANY" },
      data: { assigneeId: null },
    });

    if (taskIds.length > 0) {
      await tx.taskFollower.deleteMany({
        where: { taskId: { in: taskIds }, userId: memberUserId },
      });
    }

    await tx.notification.deleteMany({
      where: { projectId, userId: memberUserId },
    });

    await tx.projectMember.deleteMany({
      where: { projectId, userId: memberUserId },
    });
    return true;
  });
  if (!removed) return { error: externalTaskNeedsReassignment };
  queueDriveSharingSync(projectId);

  revalidatePath(`/projects/${projectId}`);
  revalidatePath("/");
  revalidatePath("/team");
  revalidatePath("/notifications");
}
