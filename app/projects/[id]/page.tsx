import ProjectRolesPanel from "@/components/workload/ProjectRolesPanel";
import { getProjectRoles, listRoles } from "@/lib/workload/workRoles";
import { taskReviewEntryEnabled } from "@/lib/workload/taskReview";
import Link from "next/link";
import { parseCommentMentions } from "@/lib/commentMentions";
import type { ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { notFound, redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { canViewRevenue as hasRevenueAccess, requireUser } from "@/lib/auth";
import Sidebar from "@/components/Sidebar";
import Board from "@/components/Board";
import ProjectMembersPanel from "@/components/ProjectMembersPanel";
import ProjectEditButton from "@/components/ProjectEditButton";
import ProjectActionsMenu from "@/components/ProjectActionsMenu";
import { chatAppConfigured, chatAppProblem } from "@/lib/googleChatApp";
import ProjectChatButton from "@/components/ProjectChatButton";
import { canAddChatApp, canManageChatSpaces, googleWorkspaceConfigured } from "@/lib/googleWorkspace";
import ProjectFilesPanel from "@/components/ProjectFilesPanel";
import ProjectFinancePanel from "@/components/ProjectFinancePanel";
import ProjectStatusSelect from "@/components/ProjectStatusSelect";
import ProjectPinButton from "@/components/ProjectPinButton";
import ProjectTabNav, { type ProjectTabKey } from "@/components/ProjectTabNav";
import MeetingComposer from "@/components/MeetingComposer";
import { hasFeature } from "@/lib/accountFeatures";
import { financeEnabled, meetingsEnabled } from "@/lib/features";
import ProjectTaskViews from "@/components/workload/ProjectTaskViews";
import { stageAApi } from "@/lib/workload/stageAData";
import { addDays, pickEventDate, todayVN } from "@/lib/workload/timelineDates";
import EventCountdown from "@/components/workload/EventCountdown";
import { crmAllowed } from "@/lib/crm/access";
import { loadMeetingComposerData } from "@/lib/meetingComposerData";
import {
  formatVND,
  projectStatusColor,
  projectCategoryInfo,
  type MemberDTO,
  type TaskDTO,
} from "@/lib/types";
import { formatExecutionRange, toDateInputVN } from "@/lib/dates";
import { loadProgramTypes, programTypeDisplay } from "@/lib/programTypes";
import { FINANCE_APPROVER_ROLES, canSetFinanceApprovers } from "@/lib/financePolicy";
import { ROLE_LABELS, isUserRole } from "@/lib/roles";
import { storedFileDriveUrl } from "@/lib/storedFileResponse";
import { loadProjectCreationContext } from "@/lib/crm/projectCreationContext";
import { visibleProjectStatusKeys } from "@/lib/crm/projectCreation";
import { legacyProjectRedirectHref } from "@/lib/crm/legacyRedirect";

function extractProjectMetadata(description: string | null) {
  if (!description) return { poNumber: null, poDate: null };
  const lines = description.split(/\r?\n/).map((line) => line.trim());
  const poNumber =
    lines.find((line) => /^PO:\s*/i.test(line))?.replace(/^PO:\s*/i, "") ??
    null;
  const poDate =
    lines
      .find((line) => /^Ngày PO:\s*/i.test(line))
      ?.replace(/^Ngày PO:\s*/i, "") ?? null;
  return { poNumber, poDate };
}

export default async function ProjectPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string; task?: string; google?: string; chat?: string; view?: string }>;
}) {
  const { id } = await params;
  const { tab, task: requestedTaskId, google: googleResult, chat: chatIntent, view: requestedView } = await searchParams;
  const user = await requireUser();
  const crmOn = await crmAllowed(user);
  const project = await prisma.project.findUnique({
    where: { id },
    include: {
      client: { select: { id: true, name: true } },
      sourceOpportunity: { select: { id: true, name: true } },
      responsibleTeam: { select: { id: true, name: true } },
      responsibleGroup: { select: { id: true, name: true } },
      account: {
        select: {
          id: true,
          name: true,
          user: { select: { name: true, email: true, avatarUrl: true } },
          team: { select: { id: true, name: true } },
        },
      },
      icApprover: { select: { name: true } },
      acApprover: { select: { name: true } },
      members: {
        include: {
          user: {
            select: { id: true, name: true, email: true, avatarUrl: true, isActive: true },
          },
        },
        orderBy: { createdAt: "asc" },
      },
      tasks: {
        include: {
          creator: { select: { id: true, name: true, avatarUrl: true } },
          comments: {
            include: {
              author: { select: { id: true, name: true, avatarUrl: true } },
            },
            orderBy: { createdAt: "asc" },
          },
          followers: {
            include: {
              user: { select: { id: true, name: true, avatarUrl: true } },
            },
          },
          // Chỉ lấy thông tin mô tả; nội dung tệp tải riêng qua API khi bấm tải về.
          files: {
            select: {
              id: true,
              kind: true,
              name: true,
              mimeType: true,
              size: true,
              createdAt: true,
              driveFileId: true,
              uploader: { select: { id: true, name: true } },
            },
            orderBy: { createdAt: "asc" },
          },
        },
        orderBy: { order: "asc" },
      },
      files: {
        select: {
          id: true,
          sourceOpportunityId: true,
          name: true,
          mimeType: true,
          size: true,
          createdAt: true,
          driveFileId: true,
          uploader: {
            select: { id: true, name: true, avatarUrl: true },
          },
        },
        orderBy: { createdAt: "desc" },
      },
    },
  });

  if (!project) {
    const legacyHref = crmOn ? await legacyProjectRedirectHref(prisma, id) : null;
    if (legacyHref) redirect(legacyHref);
    notFound();
  }
  const isMember = project.members.some((m) => m.userId === user.id);
  if (!isMember && user.role !== "ADMIN") redirect("/");
  const creationContext = await loadProjectCreationContext(prisma, user.id);
  const statusGroups = creationContext.crmOn ? await prisma.project.groupBy({
    by: ["status"], where: { status: { in: ["BIDDING", "FAIL"] } }, _count: { _all: true },
  }) : [];
  const statusKeys = visibleProjectStatusKeys(creationContext, {
    current: project.status, hasSourceOpportunity: Boolean(project.sourceOpportunityId),
    statusCounts: {
      BIDDING: statusGroups.find(({ status }) => status === "BIDDING")?._count._all ?? 0,
      FAIL: statusGroups.find(({ status }) => status === "FAIL")?._count._all ?? 0,
    },
  });

  const showMeetings = meetingsEnabled();
  const showFinance = financeEnabled();
  const workloadOn = hasFeature(user, "WORKLOAD");
  const canEditApprovers =
    showFinance &&
    (project.ownerId === user.id || user.role === "ADMIN") &&
    canSetFinanceApprovers(user.role);
  const [sidebarProjects, clients, accounts, availableUsers, memberGroups, teams, meetingData, approverUsers] = await Promise.all([
    prisma.project.findMany({
      where: { members: { some: { userId: user.id } } },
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
    }),
    prisma.client.findMany({
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    prisma.account.findMany({
      where: { user: { isActive: true, role: { in: ["ADMIN", "ACCOUNT"] } } },
      select: {
        id: true,
        name: true,
        userId: true,
        user: { select: { name: true, email: true, avatarUrl: true } },
        team: { select: { name: true } },
      },
      orderBy: { user: { name: "asc" } },
    }),
    prisma.user.findMany({
      where: {
        isActive: true,
        memberships: { none: { projectId: id } },
      },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        avatarUrl: true,
      },
      orderBy: { name: "asc" },
    }),
    prisma.memberGroup.findMany({
      include: {
        members: {
          include: {
            user: {
              select: { id: true, name: true, email: true, avatarUrl: true },
            },
          },
          orderBy: { user: { name: "asc" } },
        },
      },
      orderBy: { name: "asc" },
    }),
    prisma.salesTeam.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
    // Phần họp đang tắt (ví dụ production) thì không tải dữ liệu và không hiện nút.
    showMeetings ? loadMeetingComposerData() : null,
    canEditApprovers
      ? prisma.user.findMany({
          where: {
            isActive: true,
            deletedAt: null,
            role: { in: [...FINANCE_APPROVER_ROLES] },
          },
          select: { id: true, name: true, email: true, avatarUrl: true, role: true },
          orderBy: { name: "asc" },
        })
      : [],
  ]);
  // Chọn sẵn thành viên dự án đang hoạt động; người tổ chức (người đang xem) không tự mời mình.
  const meetingAttendeeIds = project.members
    .filter((member) => member.user.isActive && member.userId !== user.id)
    .map((member) => member.userId);

  const members: MemberDTO[] = project.members.map((m) => ({
    userId: m.userId,
    role: m.role,
    user: m.user,
  }));

  const reviewEnabled = await taskReviewEntryEnabled(prisma);
  const tasks: TaskDTO[] = project.tasks.map((t) => ({
    id: t.id,
    fromOpportunity: crmOn && t.sourceOpportunityId !== null,
    title: t.title,
    description: t.description,
    result: t.result,
    status: t.status,
    executionParty: t.executionParty,
    externalPartyName: t.externalPartyName,
    priority: t.priority,
    startDate: t.startDate?.toISOString() ?? null,
    dueDate: t.dueDate?.toISOString() ?? null,
    order: t.order,
    assigneeId: t.assigneeId,
    creator: t.creator,
    completedAt: t.completedAt?.toISOString() ?? null,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
    comments: t.comments.map((c) => ({
      id: c.id,
      body: c.body,
      mentions: parseCommentMentions(c.mentions, c.body),
      createdAt: c.createdAt.toISOString(),
      author: c.author,
    })),
    followers: t.followers.map((f) => f.user),
    files: t.files.map((f) => ({
      id: f.id,
      kind: f.kind === "RESULT" ? "RESULT" : "BRIEF",
      name: f.name,
      mimeType: f.mimeType,
      size: f.size,
      createdAt: f.createdAt.toISOString(),
      driveUrl: storedFileDriveUrl(f),
      uploader: f.uploader,
    })),
  }));

  const isOwner = project.ownerId === user.id;
  // Tab Tài chính chỉ có ở dự án Khách hàng (dự án Nội bộ không có báo giá/IC).
  const hasFinanceTab = showFinance && project.category === "CLIENT";
  const activeTab =
    tab === "files" || tab === "info" || tab === "members"
      ? tab
      : tab === "finance" && hasFinanceTab
        ? "finance"
        : "tasks";
  const canManageChat = isMember || user.role === "ADMIN";
  const viewerProfile = await prisma.user.findUnique({
    where: { id: user.id },
    select: { googleToken: true, googleScopes: true, pinnedProjectIds: true },
  });
  const canViewRevenue = hasRevenueAccess(user.role) && project.category === "CLIENT";
  const categoryInfo = projectCategoryInfo(project.category);
  const projectMetadata = extractProjectMetadata(project.description);
  const programTypes = await loadProgramTypes(prisma, { activeOnly: false });
  const typeInfo = programTypeDisplay(programTypes, project.type);
  const executionRange = formatExecutionRange(
    project.executionStartAt,
    project.executionEndAt
  );
  const accountName =
    project.account?.user?.name ?? project.account?.name ?? null;
  const initialTaskId = project.tasks.some((task) => task.id === requestedTaskId)
    ? requestedTaskId ?? null
    : null;

  // Phase 18 Stage A: Gantt dùng chung task với Kanban, chỉ khi bật Điều phối.
  const timelineWindow = { from: addDays(todayVN(), -21), to: addDays(todayVN(), 69) };
  const timelineResult =
    workloadOn && activeTab === "tasks"
      ? await (await stageAApi()).getProjectTimeline({ projectId: project.id, ...timelineWindow })
      : null;
  const timeline = timelineResult?.ok ? timelineResult.data : null;
  const taskView = requestedView === "gantt" && workloadOn ? "gantt" : "kanban";
  const eventDate = timeline
    ? pickEventDate(
        timeline.asOf,
        timeline.milestones.filter((milestone) => milestone.isEventDay).map((milestone) => milestone.onDate),
      )
    : null;
  const [roleCatalog, projectRoles] = workloadOn && activeTab === "members"
    ? await Promise.all([listRoles(prisma, user), getProjectRoles(prisma, user, project.id)])
    : [null, null];

  // Tab Tài chính mở toàn màn hình (không thanh bên, đầu trang gọn) để bảng IC có đủ chỗ.
  if (activeTab === "finance") {
    const tabLinks = [
      { href: `/projects/${project.id}`, label: "Task" },
      { href: `/projects/${project.id}?tab=files`, label: "Tài liệu" },
    ];
    return (
      <div className="flex min-h-screen flex-col bg-[#f7f8fa] md:h-screen md:max-h-screen md:overflow-hidden">
        <header className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-zinc-200 bg-white px-4 py-2.5 sm:px-5">
          <Link
            href={`/projects/${project.id}`}
            className="inline-flex items-center gap-1.5 rounded-[6px] px-2 py-1.5 text-sm font-medium text-zinc-700 hover:bg-zinc-100 hover:text-zinc-950"
          >
            <ArrowLeft size={16} aria-hidden="true" />
            Về dự án
          </Link>
          <span aria-hidden="true" className="hidden h-6 w-px bg-zinc-200 sm:block" />
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <span
              className="h-2.5 w-2.5 shrink-0 rounded-full"
              style={{ backgroundColor: projectStatusColor(project.status) }}
            />
            <h1 className="truncate text-base font-semibold text-zinc-950 sm:text-lg">
              {project.name}
              <span className="font-normal text-zinc-500"> · Báo giá &amp; IC</span>
            </h1>
          </div>
          <nav aria-label="Các tab khác của dự án" className="flex gap-1">
            {tabLinks.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className="rounded-[7px] px-3 py-1.5 text-sm font-medium text-zinc-500 transition-colors hover:bg-zinc-50 hover:text-zinc-900"
              >
                {item.label}
              </Link>
            ))}
          </nav>
        </header>
        <ProjectFinancePanel projectId={project.id} viewer={{ id: user.id, role: user.role }} />
      </div>
    );
  }

  const activeTabKey: ProjectTabKey | null =
    activeTab === "tasks" ? (workloadOn ? taskView : "tasks") : activeTab;

  const infoRows: { label: string; value: ReactNode }[] = [
    {
      label: "Phân loại",
      value: (
        <span className="flex flex-wrap gap-1.5">
          <span className={`tf-badge ${categoryInfo.className}`}>{categoryInfo.label}</span>
          {project.category === "CLIENT" && <span className={`tf-badge ${typeInfo.className}`}>{typeInfo.label}</span>}
        </span>
      ),
    },
    { label: "Thực hiện", value: executionRange ?? "Chưa có ngày" },
    {
      label: project.category === "CLIENT" ? "Team" : "Phụ trách",
      value:
        project.category === "CLIENT"
          ? project.account?.team.name ?? "Cần gán Account"
          : project.responsibleGroup?.name ?? project.responsibleTeam?.name ?? "Chưa gán Team/phòng ban",
    },
  ];
  if (project.category === "CLIENT") {
    infoRows.push({
      label: "Account",
      value: accountName ?? <span className="font-medium text-amber-600">Cần gán Account</span>,
    });
  }
  if (project.client?.name) {
    infoRows.push({
      label: "Khách hàng",
      value: crmOn ? (
        <Link href={`/crm/clients/${project.client.id}`} className="hover:underline">{project.client.name}</Link>
      ) : (
        project.client.name
      ),
    });
  }
  if (crmOn && project.sourceOpportunity) {
    infoRows.push({
      label: "Từ Cơ hội",
      value: (
        <Link href={`/crm/opportunities/${project.sourceOpportunity.id}`} className="hover:underline">
          {project.sourceOpportunity.name}
        </Link>
      ),
    });
  }
  if (projectMetadata.poNumber) infoRows.push({ label: "PO", value: projectMetadata.poNumber });
  if (projectMetadata.poDate) infoRows.push({ label: "Ngày PO", value: projectMetadata.poDate });
  if (canViewRevenue) infoRows.push({ label: "Doanh thu", value: formatVND(project.revenue) });
  if (canViewRevenue && showFinance) {
    infoRows.push({ label: "Duyệt IC", value: project.icApprover?.name ?? "Chưa chọn" });
    infoRows.push({ label: "Duyệt AC", value: project.acApprover?.name ?? "Chưa chọn" });
  }

  return (
    <div className="tf-shell">
      <Sidebar user={user} projects={sidebarProjects} activeProjectId={id} />

      <main className="tf-main flex flex-col overflow-hidden bg-white md:h-screen md:max-h-screen">
        <header className="border-b border-zinc-200 bg-white px-4 pt-3 sm:px-6">
          <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <span
                className="h-3 w-3 shrink-0 rounded-full"
                style={{ backgroundColor: projectStatusColor(project.status) }}
              />
              <h1 className="line-clamp-2 text-lg font-semibold text-zinc-950 sm:truncate sm:text-xl">
                {project.name}
              </h1>
              <ProjectPinButton
                projectId={project.id}
                pinned={viewerProfile?.pinnedProjectIds.includes(project.id) ?? false}
              />
            </div>

            <div className="flex min-w-0 flex-wrap items-center gap-2 lg:justify-end">
              <ProjectStatusSelect
                projectId={project.id}
                status={project.status}
                statusKeys={statusKeys}
                canEdit={isOwner || user.role === "ADMIN"}
              />
              {canViewRevenue && (
                <span className="whitespace-nowrap px-1 text-sm font-semibold text-zinc-800">
                  {formatVND(project.revenue)}
                </span>
              )}
              <ProjectEditButton
                programTypes={programTypes.filter((t) => t.active || t.code === project.type)}
                project={{
                  id: project.id,
                  name: project.name,
                  description: project.description,
                  type: project.type,
                  category: project.category,
                  responsibleTeamId: project.responsibleTeamId,
                  responsibleGroupId: project.responsibleGroupId,
                  hasPurchaseOrder: Boolean(project.purchaseOrderNumber),
                  executionStartAt: project.executionStartAt
                    ? toDateInputVN(project.executionStartAt)
                    : null,
                  executionEndAt: project.executionEndAt
                    ? toDateInputVN(project.executionEndAt)
                    : null,
                  revenue: hasRevenueAccess(user.role) ? project.revenue : null,
                  clientId: project.clientId,
                  clientName: project.client?.name ?? null,
                  accountId: project.accountId,
                  accountName:
                    project.account?.user?.name ??
                    project.account?.name ??
                    null,
                  icApproverId: project.icApproverId,
                  acApproverId: project.acApproverId,
                }}
                approverOptions={approverUsers.map((approver) => ({
                  id: approver.id,
                  name: approver.name,
                  email: approver.email,
                  avatarUrl: approver.avatarUrl,
                  meta: isUserRole(approver.role) ? ROLE_LABELS[approver.role] : null,
                }))}
                canEditApprovers={canEditApprovers}
                clients={clients}
                responsibilityOptions={{
                  teams,
                  groups: memberGroups.map(({ id, name }) => ({ id, name })),
                }}
                accounts={accounts.map((account) => ({
                  id: account.id,
                  name:
                    account.user?.name ??
                    `${account.name} (dữ liệu cũ - cần liên kết)`,
                  email: account.user?.email ?? null,
                  avatarUrl: account.user?.avatarUrl ?? null,
                  meta: account.team.name,
                  teamName: account.team.name,
                }))}
                canEdit={isOwner || user.role === "ADMIN"}
                canEditRevenue={hasRevenueAccess(user.role)}
              />
              {meetingData && (
                <MeetingComposer
                  {...meetingData.composerProps}
                  organizerId={user.id}
                  initialAttendeeIds={meetingAttendeeIds}
                  projectId={project.id}
                  triggerLabel="Tạo cuộc họp"
                  triggerClassName="tf-button-secondary !min-h-9 !px-3 !py-1.5 text-sm"
                />
              )}
              <ProjectChatButton
                projectId={project.id}
                space={project.googleChatSpaceUri ? { uri: project.googleChatSpaceUri } : null}
                canManage={canManageChat}
                canUnlink={isOwner || user.role === "ADMIN" || project.googleChatSpaceById === user.id}
                viewerConnected={Boolean(
                  viewerProfile?.googleToken &&
                    canManageChatSpaces(viewerProfile.googleScopes) &&
                    (!chatAppConfigured() || canAddChatApp(viewerProfile.googleScopes))
                )}
                configured={googleWorkspaceConfigured()}
                chatAppReady={chatAppConfigured()}
                chatAppProblem={chatAppProblem()}
                autoCreate={chatIntent === "create"}
                googleResult={googleResult ?? null}
              />
              {isOwner && <ProjectActionsMenu projectId={project.id} />}
            </div>
          </div>

          <div className="mt-2">
            <ProjectTabNav
              projectId={project.id}
              active={activeTabKey}
              showGantt={workloadOn}
              showCostflow={hasFeature(user, "COSTFLOW")}
              showFinance={hasFinanceTab}
              memberCount={members.length}
              fileCount={project.files.length}
              showAi={hasFeature(user, "AI")}
              end={
                activeTab === "tasks" && eventDate && timeline ? (
                  <span className="hidden shrink-0 text-xs text-zinc-500 sm:inline">
                    <EventCountdown asOf={timeline.asOf} date={eventDate} withDate />
                  </span>
                ) : null
              }
            />
          </div>
        </header>

        {activeTab === "info" ? (
          <div className="flex-1 overflow-auto bg-[#f7f8fa] p-4 sm:p-6">
            <section className="mx-auto w-full max-w-3xl rounded-[14px] border border-zinc-200 bg-white p-5 shadow-sm sm:p-6">
              <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-[140px_1fr]">
                {infoRows.map((row) => (
                  <div key={row.label} className="contents">
                    <dt className="text-zinc-500">{row.label}</dt>
                    <dd className="text-zinc-900">{row.value}</dd>
                  </div>
                ))}
              </dl>
              <div className="mt-6 border-t border-zinc-100 pt-5">
                <h2 className="mb-2 text-sm font-semibold text-zinc-900">Mô tả</h2>
                <p className="whitespace-pre-line text-sm leading-6 text-zinc-600">
                  {project.description || "Chưa có mô tả."}
                </p>
              </div>
            </section>
          </div>
        ) : activeTab === "members" ? (
          <div className="flex-1 overflow-auto bg-[#f7f8fa] p-4 sm:p-6">
            <ProjectMembersPanel
              layout="list"
              projectId={project.id}
              members={members}
              availableUsers={availableUsers}
              memberGroups={memberGroups
                .map((group) => ({
                  id: group.id,
                  name: group.name,
                  members: group.members
                    .map((member) => member.user)
                    .filter(
                      (groupUser) =>
                        !project.members.some(
                          (projectMember) =>
                            projectMember.userId === groupUser.id
                        )
                    ),
                }))
                .filter((group) => group.members.length > 0)}
              ownerId={project.ownerId}
              currentUserId={user.id}
            />
            {roleCatalog?.ok && projectRoles?.ok && (
              <ProjectRolesPanel
                projectId={project.id}
                roles={roleCatalog.data}
                initial={projectRoles.data}
                members={members}
                canEdit={isMember || user.role === "ADMIN"}
              />
            )}
          </div>
        ) : activeTab === "files" ? (
          <div className="flex-1 overflow-auto bg-[#f7f8fa] p-4 sm:p-6">
            <ProjectFilesPanel
              projectId={project.id}
              currentUserId={user.id}
              canManageAll={isOwner || user.role === "ADMIN"}
              initialFiles={project.files.map(({ driveFileId, sourceOpportunityId, ...file }) => ({
                ...file,
                fromOpportunity: crmOn && sourceOpportunityId !== null,
                createdAt: file.createdAt.toISOString(),
                driveUrl: storedFileDriveUrl({ driveFileId, mimeType: file.mimeType }),
              }))}
            />
          </div>
        ) : timeline ? (
          <ProjectTaskViews
            key={taskView}
            reviewEnabled={reviewEnabled}
            projectId={project.id}
            tasks={tasks}
            members={members}
            currentUserId={user.id}
            initialTaskId={initialTaskId}
            initialView={taskView}
            timeline={timeline}
            window={timelineWindow}
          />
        ) : (
          <Board
            reviewEnabled={reviewEnabled}
            projectId={project.id}
            tasks={tasks}
            members={members}
            currentUserId={user.id}
            initialTaskId={initialTaskId}
          />
        )}
      </main>
    </div>
  );
}
