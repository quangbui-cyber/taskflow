import Link from "next/link";
import { redirect } from "next/navigation";
import { FileDown, IdCard } from "lucide-react";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canManageHr, missingRecordFields } from "@/lib/employeeRecords";
import { BIRTHDAY_TEST_EMAIL } from "@/lib/birthdayEmail";
import Sidebar from "@/components/Sidebar";
import HubTabs from "@/components/HubTabs";
import MemberGroupManager from "@/components/MemberGroupManager";
import PeopleList from "@/components/people/PeopleList";
import { BirthdayTestButton, CreateEmployeeButton, HrImportButton } from "@/components/EmployeeRecords";

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, "vi", { sensitivity: "base" });

async function People({ isAdmin }: { isAdmin: boolean }) {
  const people = await prisma.user.findMany({
    where: { deletedAt: null },
    select: {
      id: true,
      name: true,
      email: true,
      avatarUrl: true,
      isActive: true,
      role: true,
      manager: { select: { name: true } },
      groupMemberships: { select: { group: { select: { name: true } } } },
      employeeRecord: {
        select: {
          fullName: true,
          dateOfBirth: true,
          idNumber: true,
          address: true,
          phone: true,
          startDate: true,
        },
      },
    },
  });

  // CCCD và địa chỉ không gửi xuống trình duyệt ở danh sách; chỉ báo mục nào còn thiếu.
  return (
    <PeopleList
      showRoles={isAdmin}
      people={people.sort(byName).map((person) => ({
        id: person.id,
        name: person.name,
        fullName: person.employeeRecord?.fullName ?? null,
        email: person.email,
        avatarUrl: person.avatarUrl,
        isActive: person.isActive,
        role: isAdmin ? person.role : null,
        groups: person.groupMemberships.map((membership) => membership.group.name).sort(),
        managerName: person.manager?.name ?? null,
        phone: person.employeeRecord?.phone ?? null,
        missing: missingRecordFields(person.employeeRecord),
      }))}
    />
  );
}

async function Groups() {
  const [users, groups] = await Promise.all([
    prisma.user.findMany({
      where: { isActive: true, deletedAt: null },
      select: { id: true, name: true, email: true, avatarUrl: true },
      orderBy: { name: "asc" },
    }),
    prisma.memberGroup.findMany({
      include: { members: { select: { userId: true } } },
      orderBy: { name: "asc" },
    }),
  ]);
  return (
    <MemberGroupManager
      users={users}
      groups={groups.map((group) => ({
        id: group.id,
        name: group.name,
        memberIds: group.members.map((member) => member.userId),
      }))}
    />
  );
}

/** Nhân sự: một danh sách cho hồ sơ, tài khoản và phòng ban. Admin và người phụ trách nhân sự. */
export default async function HrPage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const [user, params] = await Promise.all([requireUser(), searchParams]);
  if (!canManageHr(user)) redirect("/");
  const isAdmin = user.role === "ADMIN";
  const view = isAdmin && params.view === "groups" ? "groups" : "people";

  return (
    <div className="tf-shell">
      <Sidebar user={user} activeSection="hr" />

      <main className="tf-main">
        <HubTabs section="hr" role={user.role} isHrManager={user.isHrManager} />
        <div className="tf-page space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <span className="flex h-10 w-10 items-center justify-center rounded-[8px] bg-brand-50 text-brand-700">
                <IdCard size={20} aria-hidden="true" />
              </span>
              <h1 className="tf-page-title">Nhân sự</h1>
            </div>
            {view === "people" && (
              <div className="flex flex-wrap items-center gap-2.5">
                {user.email.toLowerCase() === BIRTHDAY_TEST_EMAIL && <BirthdayTestButton />}
                <a href="/api/hr/export" download className="tf-button-secondary">
                  <FileDown size={17} aria-hidden="true" />
                  Tải Excel
                </a>
                <HrImportButton />
                <CreateEmployeeButton canChooseRole={isAdmin} />
              </div>
            )}
          </div>

          {isAdmin && (
            <nav className="flex gap-1 border-b border-zinc-200" aria-label="Mục nhân sự">
              {[
                { key: "people", label: "Danh sách", href: "/hr" },
                { key: "groups", label: "Phòng ban / Nhóm", href: "/hr?view=groups" },
              ].map((tab) => (
                <Link
                  key={tab.key}
                  href={tab.href}
                  prefetch={false}
                  aria-current={view === tab.key ? "page" : undefined}
                  className={`border-b-2 px-3 py-2.5 text-sm font-medium transition-colors ${
                    view === tab.key
                      ? "border-brand-500 text-zinc-950"
                      : "border-transparent text-zinc-500 hover:text-zinc-900"
                  }`}
                >
                  {tab.label}
                </Link>
              ))}
            </nav>
          )}

          {view === "groups" ? <Groups /> : <People isAdmin={isAdmin} />}
        </div>
      </main>
    </div>
  );
}
