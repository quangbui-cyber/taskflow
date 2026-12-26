import Link from "next/link";
import { ArrowUpRight, CalendarDays } from "lucide-react";
import Avatar from "@/components/Avatar";
import { DECISION_REASON_LABELS, type PortfolioProgramDTO } from "@/lib/workload/stageAContract";
import { formatRange } from "@/lib/workload/timelineDates";
import EventCountdown from "@/components/workload/EventCountdown";

const SOURCE_BADGE: Record<PortfolioProgramDTO["sourceKind"], string | null> = {
  PROJECT: null,
  BIDDING: "Bidding",
  FORECAST: "Dự kiến",
};

/** Một dòng chương trình trong danh sách Tổng quan; không lộ link khi người xem không có quyền nguồn. */
export default function ProgramRow({ program, asOf, showReasons = true }: { program: PortfolioProgramDTO; asOf: string; showReasons?: boolean }) {
  const people = program.people.slice(0, 4);
  const more = program.people.length - people.length;
  const title = (
    <span className="truncate text-sm font-semibold text-zinc-900">{program.name}</span>
  );
  return (
    <li className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:gap-4">
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          {program.sourceHref ? (
            <Link href={program.sourceHref} prefetch={false} className="group inline-flex min-w-0 items-center gap-1 hover:underline">
              {title}
              <ArrowUpRight size={14} className="shrink-0 text-zinc-400 group-hover:text-zinc-700" aria-hidden="true" />
            </Link>
          ) : (
            title
          )}
          {SOURCE_BADGE[program.sourceKind] && <span className="tf-badge shrink-0 bg-amber-50 text-amber-700">{SOURCE_BADGE[program.sourceKind]}</span>}
        </div>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-500">
          <span>{program.teamLabel ?? "Chưa gán team"}</span>
          <span className="inline-flex items-center gap-1">
            <CalendarDays size={12} aria-hidden="true" />
            {program.workInterval ? formatRange(program.workInterval.start, program.workInterval.end) : "Chưa có lịch"}
          </span>
          {program.eventDate && <EventCountdown asOf={asOf} date={program.eventDate} withDate />}
          <span>{program.openTasks} task đang mở</span>
          {program.overdueTasks > 0 && <span className="font-medium text-red-600">{program.overdueTasks} quá hạn</span>}
        </p>
        {showReasons && program.reasons.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {program.reasons.map((reason) => (
              <span
                key={reason.kind}
                className={`tf-badge ${reason.kind === "DEADLINE_CONFLICT" || reason.kind === "FIXED_MILESTONE" ? "bg-red-50 text-red-700" : "bg-amber-50 text-amber-800"}`}
              >
                {reason.kind === "NO_ROLE" ? DECISION_REASON_LABELS[reason.kind] : `${reason.count} ${DECISION_REASON_LABELS[reason.kind]}`}
              </span>
            ))}
          </div>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {people.length === 0 ? (
          <span className="text-xs font-medium text-amber-700">Chưa có người</span>
        ) : (
          <div className="flex -space-x-1.5" aria-label={`${program.people.length} người tham gia`}>
            {people.map((person) => (
              <span key={person.userId} title={`${person.name}${person.roleLabel ? ` · ${person.roleLabel}` : " · Chưa phân công vai trò"}`} className="rounded-full ring-2 ring-white">
                <Avatar id={person.userId} name={person.name} avatarUrl={person.avatarUrl} className="h-7 w-7 text-[10px]" />
              </span>
            ))}
            {more > 0 && <span className="flex h-7 w-7 items-center justify-center rounded-full bg-zinc-100 text-[10px] font-semibold text-zinc-600 ring-2 ring-white">+{more}</span>}
          </div>
        )}
      </div>
    </li>
  );
}
