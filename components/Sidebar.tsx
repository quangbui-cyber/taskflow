import Link from "next/link";
import {
  Bell,
  Handshake,
  BriefcaseBusiness,
  CalendarDays,
  ChartColumn,
  CheckCircle2,
  House,
  Settings,
  UsersRound,
  type LucideIcon,
} from "lucide-react";
import LogoutButton from "@/components/LogoutButton";
import PushDeviceSync from "@/components/PushDeviceSync";
import Brand from "@/components/Brand";
import { SantaHat, SeasonalLights } from "@/components/Seasonal";
import { getActiveSeason } from "@/lib/seasonServer";
import Avatar from "@/components/Avatar";
import MobileSidebarMenu from "@/components/MobileSidebarMenu";
import RailLink from "@/components/RailLink";
import { projectInitials } from "@/lib/pinnedProjects";
import { canViewRevenue } from "@/lib/auth";
import { creativeEnabled, financeEnabled, meetingsEnabled } from "@/lib/features";
import { viewerFeatures } from "@/lib/featureAccess";
import { crmAllowed } from "@/lib/crm/access";
import {
  HUBS,
  hubForSection,
  visibleSections,
  type ActiveSection,
  type HubKey,
} from "@/lib/navigation";
import { canViewDossiers } from "@/lib/dossiers";
import { canManageHr } from "@/lib/employeeRecords";
import { countUnread } from "@/lib/notificationInbox";
import { prisma } from "@/lib/prisma";
import { projectStatusColor, type ProjectCategory } from "@/lib/types";

type ProjectItem = {
  id: string;
  name: string;
  color: string;
  status: string;
  category: ProjectCategory;
  responsibleTeam: { id: string; name: string } | null;
  responsibleGroup: { id: string; name: string } | null;
  account: { team: { id: string; name: string } } | null;
};

const HUB_ICONS: Record<HubKey, LucideIcon> = {
  home: House,
  work: CheckCircle2,
  crm: Handshake,
  projects: BriefcaseBusiness,
  performance: ChartColumn,
  people: UsersRound,
};


function MobileLink({
  href,
  label,
  active,
}: {
  href: string;
  label: string;
  active: boolean;
}) {
  return (
    <Link
      href={href}
      prefetch={false}
      aria-current={active ? "page" : undefined}
      className={`flex min-h-10 items-center rounded-[7px] px-3 py-2 text-sm transition-colors ${
        active
          ? "bg-brand-50 font-medium text-brand-700"
          : "text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900"
      }`}
    >
      {label}
    </Link>
  );
}

function UnreadDot({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <span className="absolute -right-1 -top-1 min-w-4 rounded-full border-2 border-white bg-red-500 px-1 text-center text-[9px] font-bold leading-3 text-white">
      {count > 99 ? "99+" : count}
    </span>
  );
}

export default async function Sidebar({
  user,
  activeProjectId,
  activeSection = "home",
}: {
  user: {
    id: string;
    name: string;
    email: string;
    role?: string;
    avatarUrl?: string | null;
    isHrManager?: boolean;
  };
  // Cây dự án đã chuyển sang trang /projects; giữ prop để các trang cũ không phải đổi.
  projects?: ProjectItem[];
  activeProjectId?: string;
  activeSection?: ActiveSection;
}) {
  const unreadCount = await countUnread(prisma, user.id);
  const features = await viewerFeatures();
  const flags = {
    showCrm: await crmAllowed(user),
    showMeetings: meetingsEnabled(),
    showRevenue: canViewRevenue(user.role ?? ""),
    showSuppliers: financeEnabled(),
    showDossiers: canViewDossiers(user.role ?? ""),
    showHr: canManageHr(user),
    showCreative: creativeEnabled(),
    showWorkload: features.workload,
    showCostflow: features.costflow,
    showAi: features.ai,
    showMail: user.role === "ADMIN",
  };
  const activeHub = activeProjectId ? "projects" : hubForSection(activeSection)?.key;

  // Dự án ghim theo thứ tự người dùng ghim; chưa ghim thì hiện vài dự án đang chạy gần nhất.
  const shortcutSelect = { id: true, name: true, status: true } as const;
  const profile = await prisma.user.findUnique({
    where: { id: user.id },
    select: { pinnedProjectIds: true },
  });
  const pinnedIds = profile?.pinnedProjectIds ?? [];
  const pinnedRows = pinnedIds.length
    ? await prisma.project.findMany({
        where: {
          id: { in: pinnedIds },
          ...(user.role === "ADMIN" ? {} : { members: { some: { userId: user.id } } }),
        },
        select: shortcutSelect,
      })
    : [];
  const pinnedProjects = pinnedIds.flatMap((id) => pinnedRows.filter((row) => row.id === id));
  const shortcutProjects = pinnedProjects.length
    ? pinnedProjects
    : await prisma.project.findMany({
        where: { status: "ON_PROCESS", members: { some: { userId: user.id } } },
        orderBy: { createdAt: "desc" },
        take: 3,
        select: shortcutSelect,
      });
  const shortcutsLabel = pinnedProjects.length ? "Dự án ghim" : "Dự án đang chạy";
  const calendarHref = "/workload/schedule";
  const isAdmin = user.role === "ADMIN";
  const unreadLabel =
    unreadCount > 0 ? `Thông báo (${unreadCount} chưa đọc)` : "Thông báo";

  const christmas = (await getActiveSeason()) === "christmas";

  return (
    <>
      <PushDeviceSync userId={user.id} />
      <aside className="sticky top-0 hidden h-screen w-[84px] shrink-0 flex-col border-r border-zinc-200 bg-white px-2 py-3 md:flex">
        <nav className="flex shrink-0 flex-col gap-1.5" aria-label="Khu vực chính">
          {HUBS.filter((hub) => hub.visible?.(flags) ?? true).map((hub) => {
            const Icon = HUB_ICONS[hub.key];
            return (
              <div key={hub.key} className="contents">
                <RailLink
                  href={hub.href}
                  label={hub.label}
                  icon={<Icon size={20} strokeWidth={1.8} aria-hidden="true" />}
                  active={activeHub === hub.key}
                  inactivePrefix={hub.key === "projects" ? calendarHref : undefined}
                />
                {hub.key === "projects" && flags.showWorkload && (
                  <RailLink
                    href={calendarHref}
                    label="Lịch"
                    icon={<CalendarDays size={20} strokeWidth={1.8} aria-hidden="true" />}
                    active={false}
                    activePrefix={calendarHref}
                  />
                )}
              </div>
            );
          })}
        </nav>

        {shortcutProjects.length > 0 && (
          <nav
            className="mt-3 flex min-h-0 flex-col items-center gap-1.5 overflow-y-auto border-t border-zinc-100 pt-3"
            aria-label={shortcutsLabel}
          >
            {shortcutProjects.map((project) => {
              const active = project.id === activeProjectId;
              return (
                <Link
                  key={project.id}
                  href={`/projects/${project.id}`}
                  prefetch={false}
                  title={project.name}
                  aria-label={project.name}
                  aria-current={active ? "page" : undefined}
                  className={`relative flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] border text-[11px] font-semibold transition-colors ${
                    active
                      ? "border-brand-300 bg-brand-100 text-brand-800"
                      : "border-zinc-200 text-zinc-700 hover:border-brand-300 hover:bg-brand-50"
                  }`}
                >
                  {projectInitials(project.name)}
                  <span
                    aria-hidden="true"
                    className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full border-2 border-white"
                    style={{ backgroundColor: projectStatusColor(project.status) }}
                  />
                </Link>
              );
            })}
          </nav>
        )}

        <div className="mt-auto flex flex-col items-center gap-2 pt-3">
          {/* Trang chủ đã có chuông riêng ở khung chào nên không lặp lại ở đây. */}
          {activeSection !== "home" && (
            <Link
              href="/notifications"
              prefetch={false}
              aria-label={unreadLabel}
              title="Thông báo"
              aria-current={activeSection === "notifications" ? "page" : undefined}
              className={`relative flex h-10 w-10 items-center justify-center rounded-[10px] transition-colors ${
                activeSection === "notifications"
                  ? "bg-brand-100 text-brand-800"
                  : "text-brand-700 hover:bg-brand-50 hover:text-brand-800"
              }`}
            >
              <Bell size={20} strokeWidth={1.8} aria-hidden="true" />
              <UnreadDot count={unreadCount} />
            </Link>
          )}
          {isAdmin && (
            <Link
              href="/admin"
              prefetch={false}
              aria-label="Cài đặt"
              title="Cài đặt"
              aria-current={activeSection === "admin" ? "page" : undefined}
              className={`flex h-10 w-10 items-center justify-center rounded-[10px] transition-colors ${
                activeSection === "admin"
                  ? "bg-brand-100 text-brand-800"
                  : "text-brand-700 hover:bg-brand-50 hover:text-brand-800"
              }`}
            >
              <Settings size={20} strokeWidth={1.8} aria-hidden="true" />
            </Link>
          )}
          <Link
            href="/profile"
            prefetch={false}
            aria-label={`Hồ sơ của tôi: ${user.name}`}
            title="Hồ sơ của tôi: tên, ảnh đại diện, sinh nhật, mật khẩu"
            aria-current={activeSection === "profile" ? "page" : undefined}
            className="relative rounded-full"
          >
            {christmas && <SantaHat />}
            <Avatar
              id={user.id}
              name={user.name}
              avatarUrl={user.avatarUrl}
              className="h-9 w-9 text-sm"
            />
          </Link>
          <LogoutButton />
        </div>
      </aside>

      <header className="sticky top-0 z-30 flex h-16 items-center justify-between border-b border-zinc-200 bg-white/95 px-4 backdrop-blur md:hidden">
        {christmas && <SeasonalLights className="absolute inset-x-0 bottom-[-14px]" />}
        <Link href="/" prefetch={false} aria-label="myCreative - Trang chủ">
          <Brand compact festive={christmas} />
        </Link>
        <div className="flex items-center gap-2">
          <Link
            href="/notifications"
            prefetch={false}
            aria-label={unreadLabel}
            className="relative flex h-11 w-11 items-center justify-center rounded-[7px] border border-zinc-200 text-zinc-600"
          >
            <Bell size={19} aria-hidden="true" />
            <UnreadDot count={unreadCount} />
          </Link>
          <MobileSidebarMenu>
            <div className="absolute right-0 top-12 z-50 max-h-[calc(100vh-80px)] w-[min(88vw,320px)] overflow-y-auto rounded-[8px] border border-zinc-200 bg-white p-3 shadow-xl">
              {HUBS.filter((hub) => hub.visible?.(flags) ?? true).map((hub) => {
                const sections = visibleSections(hub, flags);
                return (
                  <div key={hub.key} className="border-b border-zinc-100 py-2 first:pt-0 last:border-b-0">
                    {sections.length === 0 ? (
                      <MobileLink href={hub.href} label={hub.label} active={activeHub === hub.key} />
                    ) : (
                      <>
                        <p className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wide text-zinc-500">
                          {hub.label}
                        </p>
                        {sections.map((section) => (
                          <MobileLink
                            key={section.key}
                            href={section.href}
                            label={section.label}
                            active={
                              section.key === "projects"
                                ? activeHub === "projects" && activeSection !== "suppliers"
                                : activeSection === section.key
                            }
                          />
                        ))}
                      </>
                    )}
                  </div>
                );
              })}
              {(flags.showWorkload || shortcutProjects.length > 0) && (
                <div className="border-t border-zinc-200 py-2">
                  {flags.showWorkload && <MobileLink href={calendarHref} label="Lịch" active={false} />}
                  {shortcutProjects.length > 0 && (
                    <p className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-zinc-500">
                      {shortcutsLabel}
                    </p>
                  )}
                  {shortcutProjects.map((project) => (
                    <MobileLink
                      key={project.id}
                      href={`/projects/${project.id}`}
                      label={project.name}
                      active={project.id === activeProjectId}
                    />
                  ))}
                </div>
              )}
              {isAdmin && (
                <div className="border-t border-zinc-200 pt-2">
                  <MobileLink href="/admin" label="Cài đặt" active={activeSection === "admin"} />
                </div>
              )}
              <div className="mt-2 flex items-center gap-3 border-t border-zinc-200 px-2 pt-3">
                <Avatar
                  id={user.id}
                  name={user.name}
                  avatarUrl={user.avatarUrl}
                  className="h-9 w-9 text-sm"
                />
                <Link
                  href="/profile"
                  prefetch={false}
                  aria-current={activeSection === "profile" ? "page" : undefined}
                  className="min-w-0 flex-1 rounded-[6px] px-1 py-0.5 transition-colors hover:bg-zinc-100"
                  title="Hồ sơ của tôi: tên, ảnh đại diện, sinh nhật, mật khẩu"
                >
                  <p className="truncate text-sm font-medium">{user.name}</p>
                  <p className="truncate text-xs text-zinc-500">{user.email}</p>
                </Link>
                <LogoutButton />
              </div>
            </div>
          </MobileSidebarMenu>
        </div>
      </header>
    </>
  );
}
