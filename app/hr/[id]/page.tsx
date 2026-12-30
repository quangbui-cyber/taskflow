import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canManageHr, toDateInput } from "@/lib/employeeRecords";
import {
  formatLeaveDate,
  formatLeaveDays,
  leaveStatusInfo,
  leaveTypeInfo,
  summarizeLeave,
  todayInVietnam,
} from "@/lib/leave";
import { ACCOUNT_FEATURES, featureAvailable } from "@/lib/accountFeatures";
import { loadCrmAccessUserIds } from "@/lib/crm/access";
import { OPEN_PROJECT_STATUSES } from "@/lib/types";
import Avatar from "@/components/Avatar";
import HubTabs from "@/components/HubTabs";
import { LeaveQuotaInput, LeaveUsedInput } from "@/components/LeaveViews";
import RoleBadge from "@/components/RoleBadge";
import Sidebar from "@/components/Sidebar";
import AccountPanel from "@/components/people/AccountPanel";
import OrganizationPanel from "@/components/people/OrganizationPanel";
import RecordForm from "@/components/people/RecordForm";

const TABS = [
  { key: "record", label: "Hồ sơ", adminOnly: false },
  { key: "account", label: "Tài khoản", adminOnly: true },
  { key: "organization", label: "Tổ chức", adminOnly: false },
  { key: "leave", label: "Nghỉ phép", adminOnly: false },
] as const;

type TabKey = (typeof TABS)[number]["key"];

async function RecordTab({ userId, name }: { userId: string; name: string }) {
  const record = await prisma.employeeRecord.findUnique({ where: { userId } });
  return (
    <RecordForm
      key={record?.updatedAt.toISOString() ?? "new"}
      userId={userId}
      values={{
        fullName: record?.fullName ?? name,
        gender: record?.gender ?? "",
        dateOfBirth: toDateInput(record?.dateOfBirth),
        idNumber: record?.idNumber ?? "",
        phone: record?.phone ?? "",
        address: record?.address ?? "",
        startDate: toDateInput(record?.startDate),
      }}
    />
  );
}

function otherActivePeople(userId: string) {
  return prisma.user.findMany({
    where: { isActive: true, deletedAt: null, id: { not: userId } },
    select: { id: true, name: true, email: true, avatarUrl: true },
    orderBy: { name: "asc" },
  });
}

async function AccountTab({ userId, viewerId }: { userId: string; viewerId: string }) {
  const openProject = { status: { in: OPEN_PROJECT_STATUSES } };
  const [account, recipients, crmUserIds] = await Promise.all([
    prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        avatarUrl: true,
        isActive: true,
        isHrManager: true,
        isLeaveManager: true,
        enabledFeatures: true,
        accountProfile: { select: { id: true } },
        _count: {
          select: {
            ownedProjects: { where: openProject },
            assignedTasks: { where: { status: { not: "DONE" }, project: openProject } },
          },
        },
      },
    }),
    otherActivePeople(userId),
    loadCrmAccessUserIds(prisma),
  ]);
  const { accountProfile, _count, enabledFeatures, ...details } = account;
  const features = ACCOUNT_FEATURES.map((feature) => {
    const available = featureAvailable(feature.key);
    const alwaysOn = feature.key === "CRM" && account.role === "ADMIN";
    const granted = feature.key === "CRM" ? alwaysOn || crmUserIds.includes(userId) : enabledFeatures.includes(feature.key);
    return {
      ...feature,
      enabled: available && granted,
      locked: !available ? "Đang tắt trên toàn hệ thống." : alwaysOn ? "Admin luôn dùng được." : null,
    };
  });
  return (
    <AccountPanel
      account={{
        ...details,
        isAccount: Boolean(accountProfile),
        openOwnedProjectCount: _count.ownedProjects,
        openAssignedTaskCount: _count.assignedTasks,
      }}
      isSelf={userId === viewerId}
      recipients={recipients}
      features={features}
    />
  );
}

async function OrganizationTab({ userId, canEdit }: { userId: string; canEdit: boolean }) {
  const [person, groups, people] = await Promise.all([
    prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        manager: { select: { id: true, name: true, email: true, avatarUrl: true } },
        groupMemberships: { select: { groupId: true } },
        reports: {
          where: { isActive: true, deletedAt: null },
          select: { name: true },
          orderBy: { name: "asc" },
        },
      },
    }),
    prisma.memberGroup.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
    otherActivePeople(userId),
  ]);
  const joined = new Set(person.groupMemberships.map((membership) => membership.groupId));
  // Quản lý hiện tại có thể đã bị khoá tài khoản: vẫn phải hiện tên.
  const managers =
    person.manager && !people.some((option) => option.id === person.manager?.id)
      ? [person.manager, ...people]
      : people;
  return (
    <OrganizationPanel
      userId={userId}
      managerId={person.manager?.id ?? ""}
      managers={managers}
      groups={groups.map((group) => ({ ...group, member: joined.has(group.id) }))}
      reports={person.reports.map((report) => report.name)}
      canEdit={canEdit}
    />
  );
}

async function LeaveTab({ userId, name, canEdit }: { userId: string; name: string; canEdit: boolean }) {
  const year = todayInVietnam().getUTCFullYear();
  const person = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: {
      annualLeaveDays: true,
      leaveAdjustments: { where: { year }, select: { adjustmentDays: true } },
      leaveRequests: {
        where: { startDate: { gte: new Date(Date.UTC(year, 0, 1)), lt: new Date(Date.UTC(year + 1, 0, 1)) } },
        select: { id: true, type: true, status: true, days: true, startDate: true, endDate: true },
        orderBy: { startDate: "desc" },
      },
    },
  });
  const balance = summarizeLeave(
    person.leaveRequests,
    person.annualLeaveDays,
    person.leaveAdjustments[0]?.adjustmentDays ?? 0
  );

  return (
    <section className="tf-panel overflow-hidden">
      <dl className="grid grid-cols-2 gap-5 p-5 sm:grid-cols-4 sm:p-6">
        <div>
          <dt className="tf-label">Phép năm {year}</dt>
          <dd className="text-lg font-semibold tabular-nums">
            {canEdit ? (
              <div className="flex justify-start">
                <LeaveQuotaInput key={balance.quota} userId={userId} userName={name} days={balance.quota} />
              </div>
            ) : (
              formatLeaveDays(balance.quota)
            )}
          </dd>
        </div>
        <div>
          <dt className="tf-label">Đã dùng</dt>
          <dd className="text-lg font-semibold tabular-nums">
            {canEdit ? (
              <div className="flex justify-start">
                <LeaveUsedInput key={balance.used} userId={userId} userName={name} year={year} days={balance.used} />
              </div>
            ) : (
              formatLeaveDays(balance.used)
            )}
          </dd>
        </div>
        <div>
          <dt className="tf-label">Chờ duyệt</dt>
          <dd className="text-lg font-semibold tabular-nums">{formatLeaveDays(balance.pending)}</dd>
        </div>
        <div>
          <dt className="tf-label">Còn lại</dt>
          <dd className={`text-lg font-semibold tabular-nums ${balance.remaining < 0 ? "text-red-600" : ""}`}>
            {formatLeaveDays(balance.remaining)}
          </dd>
        </div>
      </dl>
      {person.leaveRequests.length > 0 ? (
        <ul className="divide-y divide-zinc-100 border-t border-zinc-100">
          {person.leaveRequests.map((request) => (
            <li key={request.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-3 text-sm sm:px-6">
              <span className="tabular-nums text-zinc-900">
                {formatLeaveDate(request.startDate)}
                {request.endDate.getTime() !== request.startDate.getTime() && ` đến ${formatLeaveDate(request.endDate)}`}
              </span>
              <span className="text-zinc-600">
                {leaveTypeInfo(request.type).label}, {formatLeaveDays(request.days)} ngày,{" "}
                {leaveStatusInfo(request.status).label.toLocaleLowerCase("vi")}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="border-t border-zinc-100 px-5 py-4 text-sm text-zinc-500 sm:px-6">Chưa có đơn nghỉ năm {year}.</p>
      )}
    </section>
  );
}

export default async function PersonPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string }>;
}) {
  const [viewer, { id }, { tab }] = await Promise.all([requireUser(), params, searchParams]);
  if (!canManageHr(viewer)) redirect("/");
  const isAdmin = viewer.role === "ADMIN";

  const person = await prisma.user.findFirst({
    where: { id, deletedAt: null },
    select: { id: true, name: true, email: true, avatarUrl: true, role: true, isActive: true },
  });
  if (!person) notFound();

  const tabs = TABS.filter((item) => isAdmin || !item.adminOnly);
  const activeTab: TabKey = tabs.find((item) => item.key === tab)?.key ?? "record";

  return (
    <div className="tf-shell">
      <Sidebar user={viewer} activeSection="hr" />

      <main className="tf-main">
        <HubTabs section="hr" role={viewer.role} isHrManager={viewer.isHrManager} />
        <div className="tf-page-narrow space-y-5">
          <Link
            href="/hr"
            prefetch={false}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-zinc-600 hover:text-zinc-950"
          >
            <ArrowLeft size={16} aria-hidden="true" />
            Nhân sự
          </Link>
          <div className="flex items-center gap-4">
            <Avatar id={person.id} name={person.name} avatarUrl={person.avatarUrl} className="h-14 w-14 shrink-0 text-lg" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="tf-page-title break-words">{person.name}</h1>
                {isAdmin && <RoleBadge role={person.role} />}
                {!person.isActive && <span className="tf-badge bg-zinc-100 text-zinc-600">Đã khóa</span>}
              </div>
              <p className="truncate text-sm text-zinc-500">{person.email}</p>
            </div>
          </div>

          <nav className="tf-scroll-tabs flex gap-1 border-b border-zinc-200" aria-label={`Thông tin của ${person.name}`}>
            {tabs.map((item) => (
              <Link
                key={item.key}
                href={item.key === "record" ? `/hr/${person.id}` : `/hr/${person.id}?tab=${item.key}`}
                prefetch={false}
                aria-current={activeTab === item.key ? "page" : undefined}
                className={`shrink-0 border-b-2 px-3 py-2.5 text-sm font-medium transition-colors ${
                  activeTab === item.key
                    ? "border-brand-500 text-zinc-950"
                    : "border-transparent text-zinc-500 hover:text-zinc-900"
                }`}
              >
                {item.label}
              </Link>
            ))}
          </nav>

          {activeTab === "record" && <RecordTab userId={person.id} name={person.name} />}
          {activeTab === "account" && <AccountTab userId={person.id} viewerId={viewer.id} />}
          {activeTab === "organization" && <OrganizationTab userId={person.id} canEdit={isAdmin} />}
          {activeTab === "leave" && <LeaveTab userId={person.id} name={person.name} canEdit={isAdmin} />}
        </div>
      </main>
    </div>
  );
}
