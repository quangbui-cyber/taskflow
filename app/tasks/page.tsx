import { workloadEnabled } from "@/lib/features";
import { parseTaskExecutionParty, TASK_EXECUTION_PARTIES } from "@/lib/types";
import { taskReviewEntryEnabled } from "@/lib/workload/taskReview";
import Link from "next/link";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Plus,
  UsersRound,
} from "lucide-react";
import { prisma } from "@/lib/prisma";
import { activeDirectReportsWhere } from "@/lib/directReports";
import { canCreateProjects, canViewRevenue, requireUser } from "@/lib/auth";
import { daysUntil, isOverdue } from "@/lib/dates";
import Sidebar from "@/components/Sidebar";
import HubTabs from "@/components/HubTabs";
import NewTaskInline from "@/components/NewTaskInline";
import { loadCrmOwnerTargets } from "@/lib/crm/ownerTargets";
import { loadCrmActor } from "@/lib/crm/actor";
import { crmAllowed, crmAllowedUserWhere, loadCrmAccessUserIds } from "@/lib/crm/access";
import Avatar from "@/components/Avatar";
import TaskListItem, { type TaskListItemData } from "@/components/TaskListItem";
import DashboardSort from "@/components/DashboardSort";
import PerformanceBar from "@/components/PerformanceBar";
import { computePerf } from "@/lib/performance";
import { myOpenTasksWhere, assignedByMeOpenWhere, openTaskOwnerScope, taskOwnerSelect, toTaskOwnerDisplay, type TaskOwnerRow } from "@/lib/taskQueries";
import {
  OPEN_TASK_STATUS_FILTER,
  isClosedTaskStatus,
  formatVND,
  isArchivedProjectStatus,
} from "@/lib/types";

type DashboardView = "overview" | "mine" | "delegated" | "following" | "team";

const DASHBOARD_VIEWS: Array<{
  key: DashboardView;
  label: string;
  compactLabel?: string;
}> = [
  { key: "overview", label: "Tổng quan" },
  { key: "mine", label: "Của tôi" },
  { key: "delegated", label: "Đã giao" },
  { key: "following", label: "Đang theo dõi", compactLabel: "Theo dõi" },
];

const ACTIVE_PROJECT_GROUPS = [
  {
    status: "ON_PROCESS",
    label: "On Process",
    dotClassName: "bg-blue-500",
    barClassName: "bg-blue-500",
    badgeClassName: "bg-blue-100 text-blue-700",
  },
  {
    status: "BIDDING",
    label: "Bidding",
    dotClassName: "bg-amber-500",
    barClassName: "bg-amber-500",
    badgeClassName: "bg-amber-100 text-amber-700",
  },
] as const;

function onTimeRateClass(rate: number | null) {
  if (rate === null) return "text-zinc-400";
  if (rate >= 80) return "text-brand-700";
  if (rate >= 60) return "text-amber-600";
  return "text-red-600";
}

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ sort?: string; view?: string; party?: string }>;
}) {
  const user = await requireUser();
  const crmOn = await crmAllowed(user);
  const showStepLabels = workloadEnabled();
  const params = await searchParams;
  const party = parseTaskExecutionParty(params.party);
  const partyWhere = party ? { executionParty: party } : {};
  const sort = params.sort === "project" ? "project" : "due";
  const requestedView: DashboardView =
    params.view === "mine" ||
    params.view === "delegated" ||
    params.view === "following" ||
    params.view === "team"
      ? params.view
      : "overview";

  const taskInclude = {
    project: taskOwnerSelect.project,
    opportunity: taskOwnerSelect.opportunity,
    client: taskOwnerSelect.client,
    assignee: { select: { name: true } },
    creator: { select: { name: true } },
    parentTask: { select: { title: true, projectId: true } },
  } as const;

  const [projects, assignedToMe, delegatedByMe, followedTasks, directReports, crmTargets, crmUsers] = await Promise.all([
    prisma.project.findMany({
      where: { members: { some: { userId: user.id } } },
      include: {
        members: { where: { user: { isActive: true, deletedAt: null } }, select: { userId: true, role: true, user: { select: { id: true, name: true, email: true, avatarUrl: true } } } },
        _count: { select: { tasks: true, members: true } },
        tasks: { where: { status: "DONE" }, select: { id: true } },
        responsibleTeam: { select: { id: true, name: true } },
        responsibleGroup: { select: { id: true, name: true } },
        account: { select: { team: { select: { id: true, name: true } } } },
      },
      orderBy: { createdAt: "desc" },
    }),
    prisma.task.findMany({
      where: { ...myOpenTasksWhere(user.id, crmOn), ...partyWhere },
      include: taskInclude,
      orderBy: [{ dueDate: { sort: "asc", nulls: "last" } }],
    }),
    prisma.task.findMany({
      where: { ...assignedByMeOpenWhere(user.id, crmOn), ...partyWhere },
      include: taskInclude,
      orderBy: [{ dueDate: { sort: "asc", nulls: "last" } }],
    }),
    prisma.task.findMany({
      where: {
        followers: { some: { userId: user.id } },
        status: OPEN_TASK_STATUS_FILTER,
        ...partyWhere,
        AND: [openTaskOwnerScope(user.id, crmOn)],
      },
      include: taskInclude,
      orderBy: [{ dueDate: { sort: "asc", nulls: "last" } }],
    }),
    prisma.user.findMany({
      where: activeDirectReportsWhere(user.id),
      select: {
        id: true,
        name: true,
        email: true,
        avatarUrl: true,
        assignedTasks: {
          where: {
            AND: [openTaskOwnerScope(user.id, crmOn)],
            status: { not: "CANCELLED" },
            ...partyWhere,
          },
          include: taskInclude,
          orderBy: [{ dueDate: { sort: "asc", nulls: "last" } }],
        },
      },
      orderBy: { name: "asc" },
    }),
    crmOn ? loadCrmActor(user).then((actor) => loadCrmOwnerTargets(prisma, actor)) : Promise.resolve({ opportunities: [], clients: [] }),
    crmOn ? loadCrmAccessUserIds(prisma).then((ids) => prisma.user.findMany({ where: crmAllowedUserWhere(ids), select: { id: true, name: true, email: true, avatarUrl: true }, orderBy: { name: "asc" } })) : Promise.resolve([]),
  ]);

  const showPartyFilter = !!party || [...assignedToMe, ...delegatedByMe, ...followedTasks, ...directReports.flatMap((row) => row.assignedTasks)]
    .some((task) => task.executionParty !== "COMPANY") || await taskReviewEntryEnabled(prisma);
  const activeView: DashboardView =
    requestedView === "team" && directReports.length === 0
      ? "overview"
      : requestedView;
  const dashboardViews =
    directReports.length > 0
      ? [
          ...DASHBOARD_VIEWS,
          {
            key: "team" as const,
            label: "Nhân viên của tôi",
            compactLabel: "Nhân viên",
          },
        ]
      : DASHBOARD_VIEWS;

  const sortTasks = <T extends TaskOwnerRow & { dueDate: Date | null }>(
    tasks: T[]
  ) =>
    [...tasks].sort((a, b) => {
      if (sort === "project") {
        return toTaskOwnerDisplay(a).name.localeCompare(toTaskOwnerDisplay(b).name, "vi");
      }
      if (!a.dueDate) return 1;
      if (!b.dueDate) return -1;
      return a.dueDate.getTime() - b.dueDate.getTime();
    });

  const visibleAssigned = sortTasks(assignedToMe);
  const visibleDelegated = sortTasks(delegatedByMe);
  const visibleFollowing = sortTasks(
    followedTasks.filter(
      (task) =>
        task.assigneeId !== user.id &&
        task.creatorId !== user.id
    )
  );
  const visibleReports = directReports
    .map((report) => {
      const tasks = sortTasks(report.assignedTasks);
      const openTasks = tasks.filter((task) => !isClosedTaskStatus(task.status));
      const completedTasks = tasks.filter((task) => task.status === "DONE");
      return {
        ...report,
        tasks,
        openTasks,
        completedTasks,
        perf: computePerf(report.assignedTasks),
      };
    });
  const teamReports = [...visibleReports].sort(
    (a, b) =>
      b.perf.overdueOpen - a.perf.overdueOpen ||
      b.openTasks.length - a.openTasks.length ||
      a.name.localeCompare(b.name, "vi")
  );
  const maxOpenTasks = Math.max(1, ...teamReports.map((report) => report.openTasks.length));
  const teamOnTime = teamReports.reduce((sum, report) => sum + report.perf.onTime, 0);
  const teamDone = teamReports.reduce((sum, report) => sum + report.perf.done, 0);
  const teamTotals = {
    open: teamReports.reduce((sum, report) => sum + report.openTasks.length, 0),
    overdue: teamReports.reduce((sum, report) => sum + report.perf.overdueOpen, 0),
    done: teamDone,
    rate: teamDone > 0 ? Math.round((teamOnTime / teamDone) * 100) : null,
  };
  const visibleProjects = projects.filter(
    (project) => !isArchivedProjectStatus(project.status)
  );
  const groupedVisibleProjects = ACTIVE_PROJECT_GROUPS.map((group) => ({
    ...group,
    projects: visibleProjects
      .filter((project) => project.status === group.status)
      .sort((a, b) =>
        a.name.localeCompare(b.name, "vi", { sensitivity: "base" })
      ),
  }));

  const overdue = visibleAssigned.filter(
    (task) => task.dueDate && isOverdue(task.dueDate)
  );
  const dueSoon = visibleAssigned.filter(
    (task) =>
      task.dueDate && !isOverdue(task.dueDate) && daysUntil(task.dueDate) <= 3
  );
  const priorityTaskIds = new Set(
    [...overdue, ...dueSoon].map((task) => task.id)
  );
  const regularAssigned = visibleAssigned.filter(
    (task) => !priorityTaskIds.has(task.id)
  );
  const priorityTasks = [...overdue, ...dueSoon];
  const showRevenue = canViewRevenue(user.role);

  const toItem = (
    task: (typeof assignedToMe)[number],
    person?: string
  ): TaskListItemData => ({
    id: task.id,
    title: task.title,
    status: task.status,
    priority: task.priority,
    executionParty: task.executionParty,
    dueDate: task.dueDate,
    owner: toTaskOwnerDisplay(task),
    personLabel: person,
    parentTitle: showStepLabels && task.projectId && task.parentTask?.projectId === task.projectId ? task.parentTask.title : null,
  });

  const dateLabel = new Intl.DateTimeFormat("vi-VN", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "Asia/Ho_Chi_Minh",
  }).format(new Date());
  const tabHref = (view: DashboardView) => {
    const next = new URLSearchParams();
    if (sort !== "due") next.set("sort", sort);
    if (view !== "overview") next.set("view", view);
    if (party) next.set("party", party);
    const qs = next.toString();
    return qs ? `/tasks?${qs}` : "/tasks";
  };
  const currentViewTaskCount =
    activeView === "mine"
      ? visibleAssigned.length
      : activeView === "delegated"
        ? visibleDelegated.length
        : activeView === "following"
          ? visibleFollowing.length
          : activeView === "team"
            ? visibleReports.reduce((total, report) => total + report.tasks.length, 0)
            : visibleAssigned.length + visibleDelegated.length;
  return (
    <div className="tf-shell">
      <Sidebar
        user={user}
        projects={projects.map((project) => ({
          id: project.id,
          name: project.name,
          color: project.color,
          status: project.status,
          category: project.category,
          responsibleTeam: project.responsibleTeam,
          responsibleGroup: project.responsibleGroup,
          account: project.account,
        }))}
        activeSection="tasks"
      />

      <main className="tf-main bg-white">
        <HubTabs section="tasks" role={user.role} />
        <div className="grid min-h-screen lg:grid-cols-[minmax(0,1fr)_380px]">
          <div className="min-w-0 px-4 py-8 sm:px-8 lg:px-10">
            <div className="mx-auto max-w-3xl">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <h1 className="tf-page-title">Công việc</h1>
                  <p className="tf-page-subtitle first-letter:uppercase">{dateLabel}</p>
                </div>
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <DashboardSort value={sort} />
                  {canCreateProjects(user.role) && (
                    <Link href="/projects/new" prefetch={false} className="tf-button-primary">
                      <Plus size={18} strokeWidth={2} aria-hidden="true" />
                      <span className="hidden sm:inline">Tạo dự án</span>
                      <span className="sm:hidden">Tạo</span>
                    </Link>
                  )}
                </div>
              </div>

              <div className="mt-4">
                <NewTaskInline status="TODO" triggerLabel="Thêm việc" currentUserId={user.id} projects={projects.map(({ id, name, status }) => ({ id, name, status }))} crmTargets={crmTargets} members={crmUsers.map((member) => ({ userId: member.id, role: "MEMBER", user: member }))} projectMembers={Object.fromEntries(projects.map((project) => [project.id, project.members]))} />
              </div>

              <nav
                className="tf-scroll-tabs mt-6 flex w-fit rounded-[8px] bg-zinc-100 p-1"
                aria-label="Bộ lọc công việc"
              >
                {dashboardViews.map((view) => {
                  const active = activeView === view.key;
                  const count =
                    view.key === "mine"
                      ? visibleAssigned.length
                      : view.key === "delegated"
                        ? visibleDelegated.length
                        : view.key === "following"
                          ? visibleFollowing.length
                          : view.key === "team"
                            ? directReports.length
                            : priorityTasks.length;

                  return (
                    <Link
                      key={view.key}
                      href={tabHref(view.key)}
                      prefetch={false}
                      aria-current={active ? "page" : undefined}
                      className={`inline-flex min-h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[7px] px-1.5 text-xs font-medium transition-colors 2xl:gap-2 2xl:px-3 2xl:text-sm ${
                        active
                          ? "bg-white text-zinc-950 shadow-sm"
                          : "text-zinc-500 hover:text-zinc-800"
                      }`}
                    >
                      <span className={view.compactLabel ? "hidden 2xl:inline" : undefined}>
                        {view.label}
                      </span>
                      {view.compactLabel && (
                        <span className="2xl:hidden">{view.compactLabel}</span>
                      )}
                      {count > 0 && (
                        <span
                          className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                            active ? "bg-zinc-100 text-zinc-600" : "bg-white/80 text-zinc-500"
                          }`}
                        >
                          {count}
                        </span>
                      )}
                    </Link>
                  );
                })}
              </nav>

              {showPartyFilter && <form action="/tasks" method="get" className="mt-4 flex items-center gap-2">
                {sort !== "due" && <input type="hidden" name="sort" value={sort} />}
                {activeView !== "overview" && <input type="hidden" name="view" value={activeView} />}
                <select name="party" aria-label="Bên thực hiện" defaultValue={party ?? ""} className="tf-field w-fit">
                  <option value="">Tất cả các bên</option>
                  {TASK_EXECUTION_PARTIES.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
                </select>
                <button type="submit" className="tf-button-secondary">Lọc</button>
              </form>}

              {activeView === "overview" && (
                <>
                  <section className="mt-8" aria-labelledby="priority-heading">
                    <div className="flex items-center justify-between border-b border-zinc-200 pb-3">
                      <h2 id="priority-heading" className="text-base font-semibold text-zinc-900">
                        Ưu tiên hôm nay
                      </h2>
                      {priorityTasks.length > 0 && (
                        <span className={`text-sm font-medium ${overdue.length > 0 ? "text-red-600" : "text-amber-700"}`}>
                          {overdue.length > 0
                            ? `${overdue.length} quá hạn${dueSoon.length > 0 ? `, ${dueSoon.length} sắp đến hạn` : ""}`
                            : `${dueSoon.length} việc sắp đến hạn`}
                        </span>
                      )}
                    </div>
                    {priorityTasks.length > 0 ? (
                      <div>
                        {priorityTasks.map((task) => (
                          <TaskListItem key={task.id} task={toItem(task, `${task.creator.name} giao`)} />
                        ))}
                      </div>
                    ) : (
                      <div className="flex min-h-14 items-center gap-3 text-sm text-zinc-500">
                        <CheckCircle2 size={20} className="text-emerald-500" aria-hidden="true" />
                        Không có việc khẩn cấp cần xử lý.
                      </div>
                    )}
                  </section>

                  <section id="my-tasks" className="mt-8 scroll-mt-6" aria-labelledby="assigned-heading">
                    <div className="border-b border-zinc-200 pb-3">
                      <h2 id="assigned-heading" className="text-base font-semibold text-zinc-900">
                        Việc còn lại của tôi ({regularAssigned.length})
                      </h2>
                    </div>
                    {regularAssigned.length > 0 ? (
                      <div>
                        {regularAssigned.map((task) => (
                          <TaskListItem key={task.id} task={toItem(task, `${task.creator.name} giao`)} />
                        ))}
                      </div>
                    ) : (
                      <p className="py-6 text-sm text-zinc-400">Không có công việc nào ngoài nhóm ưu tiên.</p>
                    )}
                  </section>

                  <section id="delegated" className="mt-8 scroll-mt-6" aria-labelledby="delegated-heading">
                    <div className="border-b border-zinc-200 pb-3">
                      <h2 id="delegated-heading" className="text-base font-semibold text-zinc-900">
                        Việc tôi giao cho người khác ({visibleDelegated.length})
                      </h2>
                    </div>
                    {visibleDelegated.length > 0 ? (
                      <div>
                        {visibleDelegated.map((task) => (
                          <TaskListItem
                            key={task.id}
                            task={toItem(
                              task,
                              task.assignee ? `${task.assignee.name} làm` : undefined
                            )}
                          />
                        ))}
                      </div>
                    ) : (
                      <p className="py-6 text-sm text-zinc-400">Không có công việc nào.</p>
                    )}
                  </section>
                </>
              )}

              {activeView === "mine" && (
                <section id="my-tasks" className="mt-8" aria-labelledby="assigned-heading">
                  <div className="border-b border-zinc-200 pb-3">
                    <h2 id="assigned-heading" className="text-base font-semibold text-zinc-900">
                      Việc của tôi ({visibleAssigned.length})
                    </h2>
                  </div>
                  {visibleAssigned.length > 0 ? (
                    <div>
                      {visibleAssigned.map((task) => (
                        <TaskListItem key={task.id} task={toItem(task, `${task.creator.name} giao`)} />
                      ))}
                    </div>
                  ) : (
                    <p className="py-6 text-sm text-zinc-400">Không có công việc nào.</p>
                  )}
                </section>
              )}

              {activeView === "delegated" && (
                <section id="delegated" className="mt-8" aria-labelledby="delegated-heading">
                  <div className="border-b border-zinc-200 pb-3">
                    <h2 id="delegated-heading" className="text-base font-semibold text-zinc-900">
                      Đã giao ({visibleDelegated.length})
                    </h2>
                  </div>
                  {visibleDelegated.length > 0 ? (
                    <div>
                      {visibleDelegated.map((task) => (
                        <TaskListItem
                          key={task.id}
                          task={toItem(
                            task,
                            task.assignee ? `${task.assignee.name} làm` : undefined
                          )}
                        />
                      ))}
                    </div>
                  ) : (
                    <p className="py-6 text-sm text-zinc-400">Không có công việc nào.</p>
                  )}
                </section>
              )}

              {activeView === "following" && (
                <section className="mt-8" aria-labelledby="following-heading">
                  <div className="border-b border-zinc-200 pb-3">
                    <h2 id="following-heading" className="text-base font-semibold text-zinc-900">
                      Đang theo dõi ({visibleFollowing.length})
                    </h2>
                  </div>
                  {visibleFollowing.length > 0 ? (
                    <div>
                      {visibleFollowing.map((task) => (
                        <TaskListItem
                          key={task.id}
                          task={toItem(
                            task,
                            task.assignee
                              ? `${task.assignee.name} phụ trách`
                              : "Chưa có người phụ trách"
                          )}
                        />
                      ))}
                    </div>
                  ) : (
                    <p className="py-6 text-sm text-zinc-400">
                      Chưa có công việc nào cần theo dõi riêng.
                    </p>
                  )}
                </section>
              )}

              {activeView === "team" && (
                <section className="mt-8" aria-labelledby="team-report-heading">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 pb-3">
                    <div>
                      <h2 id="team-report-heading" className="text-base font-semibold text-zinc-900">
                        Báo cáo công việc của nhân viên
                      </h2>
                      <p className="mt-1 text-xs text-zinc-400">
                        {directReports.length} nhân viên trực thuộc · {currentViewTaskCount} task
                      </p>
                    </div>
                    <UsersRound size={19} className="text-zinc-400" aria-hidden="true" />
                  </div>

                  {teamReports.length > 0 ? (
                    <>
                      <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
                        {[
                          { label: "Đang mở", value: teamTotals.open, className: "text-zinc-900" },
                          {
                            label: "Quá hạn",
                            value: teamTotals.overdue,
                            className: teamTotals.overdue > 0 ? "text-red-600" : "text-zinc-400",
                          },
                          { label: "Đã xong", value: teamTotals.done, className: "text-zinc-900" },
                          {
                            label: "Đúng hạn TB",
                            value: teamTotals.rate !== null ? `${teamTotals.rate}%` : "—",
                            className: onTimeRateClass(teamTotals.rate),
                          },
                        ].map((stat) => (
                          <div key={stat.label} className="rounded-[8px] bg-zinc-50 px-3 py-2.5">
                            <p className="text-xs text-zinc-500">{stat.label}</p>
                            <p className={`mt-0.5 text-xl font-semibold tabular-nums ${stat.className}`}>
                              {stat.value}
                            </p>
                          </div>
                        ))}
                      </div>

                      <div className="mt-4">
                        <div className="divide-y divide-zinc-200 border-y border-zinc-200">
                          {teamReports.map((report) => {
                            const open = report.openTasks.length;
                            const rate =
                              report.perf.done > 0
                                ? Math.round((report.perf.onTime / report.perf.done) * 100)
                                : null;
                            const segments = [
                              { key: "overdue", label: "Quá hạn", value: report.perf.overdueOpen, className: "bg-red-500" },
                              { key: "progress", label: "Đang làm", value: report.perf.inProgress, className: "bg-blue-500" },
                              { key: "todo", label: "Cần làm", value: report.perf.todo, className: "bg-orange-500" },
                            ];
                            return (
                              <details key={report.id} className="group/report">
                                <summary className="grid cursor-pointer list-none grid-cols-[minmax(0,1fr)_auto_auto_16px] items-center gap-x-3 gap-y-2 px-1 py-3 transition-colors hover:bg-zinc-50 sm:grid-cols-[180px_minmax(0,1fr)_32px_80px_16px] [&::-webkit-details-marker]:hidden">
                                  <span className="flex min-w-0 items-center gap-2.5">
                                    <Avatar
                                      id={report.id}
                                      name={report.name}
                                      avatarUrl={report.avatarUrl}
                                      className="h-7 w-7 text-[11px]"
                                    />
                                    <span className="truncate text-sm font-medium text-zinc-900" title={report.email}>
                                      {report.name}
                                    </span>
                                  </span>
                                  <span
                                    className="order-last col-span-4 flex h-2 overflow-hidden rounded-full bg-zinc-100 sm:order-none sm:col-span-1"
                                    role="img"
                                    aria-label={`${report.perf.overdueOpen} quá hạn, ${report.perf.inProgress} đang làm, ${report.perf.todo} cần làm`}
                                  >
                                    {segments.map((segment) =>
                                      segment.value > 0 ? (
                                        <span
                                          key={segment.key}
                                          className={segment.className}
                                          style={{ width: `${(segment.value / maxOpenTasks) * 100}%` }}
                                          title={`${segment.label}: ${segment.value}`}
                                        />
                                      ) : null
                                    )}
                                  </span>
                                  <span
                                    className={`text-right text-sm tabular-nums ${open > 0 ? "font-medium text-zinc-800" : "text-zinc-400"}`}
                                    title="Việc đang mở"
                                  >
                                    {open}
                                  </span>
                                  <span className={`text-right text-xs font-medium tabular-nums ${onTimeRateClass(rate)}`}>
                                    {rate !== null ? `${rate}% đúng` : <span className="font-normal">chưa có</span>}
                                  </span>
                                  <ChevronDown
                                    size={15}
                                    className="text-zinc-300 transition-transform group-open/report:rotate-180"
                                    aria-hidden="true"
                                  />
                                </summary>

                                <div className="space-y-6 bg-zinc-50/60 px-3 py-5 sm:px-5">
                                  <p className="text-xs text-zinc-400">{report.email}</p>
                                  <PerformanceBar perf={report.perf} />

                                  <div>
                                    <h3 className="mb-1 text-xs font-semibold uppercase text-zinc-400">
                                      Đang thực hiện ({report.openTasks.length})
                                    </h3>
                                    {report.openTasks.length > 0 ? (
                                      <div className="bg-white px-2">
                                        {report.openTasks.map((task) => (
                                          <TaskListItem
                                            key={task.id}
                                            task={toItem(task, `${report.name} phụ trách`)}
                                          />
                                        ))}
                                      </div>
                                    ) : (
                                      <p className="py-3 text-sm text-zinc-400">Không có công việc đang mở.</p>
                                    )}
                                  </div>

                                  <div>
                                    <h3 className="mb-1 text-xs font-semibold uppercase text-zinc-400">
                                      Đã hoàn thành ({report.completedTasks.length})
                                    </h3>
                                    {report.completedTasks.length > 0 ? (
                                      <div className="bg-white px-2">
                                        {report.completedTasks.map((task) => (
                                          <TaskListItem
                                            key={task.id}
                                            task={toItem(task, `${report.name} hoàn thành`)}
                                          />
                                        ))}
                                      </div>
                                    ) : (
                                      <p className="py-3 text-sm text-zinc-400">Chưa có công việc hoàn thành.</p>
                                    )}
                                  </div>
                                </div>
                              </details>
                            );
                          })}
                        </div>
                        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 px-1 text-xs text-zinc-500">
                          <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-red-500" aria-hidden="true" />Quá hạn</span>
                          <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-blue-500" aria-hidden="true" />Đang làm</span>
                          <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-orange-500" aria-hidden="true" />Cần làm</span>
                        </div>
                      </div>
                    </>
                  ) : (
                    <p className="py-8 text-sm text-zinc-400">Không có báo cáo phù hợp.</p>
                  )}
                </section>
              )}

            </div>
          </div>

          <aside id="projects" className="border-t border-zinc-200 bg-zinc-50/40 px-5 py-8 lg:border-l lg:border-t-0">
            <div className="mx-auto max-w-xl lg:sticky lg:top-8">
              <div className="flex items-center justify-between border-b border-zinc-200 pb-4">
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-semibold">Dự án đang chạy</h2>
                  <span className="tf-badge bg-zinc-200/70 text-zinc-600">{visibleProjects.length}</span>
                </div>
                <ChevronRight size={18} className="text-zinc-400" aria-hidden="true" />
              </div>

              <div>
                {groupedVisibleProjects.map((group) =>
                  group.projects.length > 0 ? (
                    <details key={group.status} open className="group/status pt-5">
                      <summary className="flex cursor-pointer list-none items-center gap-2 pb-1 [&::-webkit-details-marker]:hidden">
                        <span
                          className={`h-3 w-1 rounded-full ${group.dotClassName}`}
                          aria-hidden="true"
                        />
                        <h3 className="text-xs font-semibold uppercase text-zinc-500">
                          {group.label}
                        </h3>
                        <span className="text-xs text-zinc-400">
                          {group.projects.length}
                        </span>
                        <ChevronDown
                          size={15}
                          className="ml-auto text-zinc-400 transition-transform group-open/status:rotate-180"
                          aria-hidden="true"
                        />
                      </summary>
                      <div className="divide-y divide-zinc-200">
                        {group.projects.map((project) => {
                          const done = project.tasks.length;
                          const total = project._count.tasks;
                          const percent =
                            total > 0 ? Math.round((done / total) * 100) : 0;
                          return (
                            <Link
                              key={project.id}
                              href={`/projects/${project.id}`}
                              prefetch={false}
                              className="group block py-4"
                            >
                              <div className="flex items-start gap-3">
                                <span
                                  className={`mt-1 h-3 w-3 shrink-0 rounded-full ${group.dotClassName}`}
                                  aria-hidden="true"
                                />
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-start justify-between gap-3">
                                    <h4 className="line-clamp-2 text-sm font-semibold text-zinc-900 group-hover:text-brand-700 sm:truncate">
                                      {project.name}
                                    </h4>
                                    <span
                                      className={`tf-badge shrink-0 ${group.badgeClassName}`}
                                    >
                                      {group.label}
                                    </span>
                                  </div>
                                  <span className="mt-2 inline-block text-xs text-zinc-500">
                                    {project.category === "INTERNAL" ? "Nội bộ" : "Khách hàng"}
                                  </span>
                                  {showRevenue && project.category === "CLIENT" && project.revenue > 0 && (
                                    <p className="mt-2 text-sm font-semibold text-zinc-600">
                                      {formatVND(project.revenue)}
                                    </p>
                                  )}
                                  <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-zinc-200">
                                    <div
                                      className={`h-full rounded-full transition-all ${group.barClassName}`}
                                      style={{ width: `${percent}%` }}
                                    />
                                  </div>
                                  <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-zinc-400">
                                    <span>{done}/{total} task hoàn thành</span>
                                    <span>{project._count.members} thành viên</span>
                                  </div>
                                </div>
                              </div>
                            </Link>
                          );
                        })}
                      </div>
                    </details>
                  ) : null
                )}
                {visibleProjects.length === 0 && (
                  <p className="py-8 text-sm text-zinc-400">Không tìm thấy dự án phù hợp.</p>
                )}
              </div>
            </div>
          </aside>
        </div>
      </main>
    </div>
  );
}
