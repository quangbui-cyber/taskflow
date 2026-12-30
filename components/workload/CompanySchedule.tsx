"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, CalendarClock, List, GanttChart } from "lucide-react";
import Avatar from "@/components/Avatar";
import type { CompanyScheduleDTO, ISODate, PortfolioProgramDTO } from "@/lib/workload/stageAContract";
import { addDays, countdownLabel, diffDays, eachDay, formatDayMonth, formatRange, isoWeekday, rangeOverlaps } from "@/lib/workload/timelineDates";
import EventCountdown from "@/components/workload/EventCountdown";

const DW = 26;
const ROW_H = 44;

export default function CompanySchedule({ data }: { data: CompanyScheduleDTO }) {
  const [mode, setMode] = useState<"timeline" | "list">("timeline");
  const scrollerRef = useRef<HTMLDivElement>(null);
  const { from, to } = data.range;
  const days = useMemo(() => eachDay(from, to), [from, to]);
  const width = days.length * DW;
  const x = (date: ISODate) => diffDays(from, date) * DW;
  const clamp = (date: ISODate) => (date < from ? from : date > to ? to : date);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || data.asOf < from || data.asOf > to) return;
    const left = Math.max(0, x(addDays(data.asOf, -3)));
    scroller.scrollLeft = left;
    const frame = requestAnimationFrame(() => {
      scroller.scrollLeft = left;
    });
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, mode]);

  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const person of data.people) for (const item of person.counts) map.set(`${person.userId}|${item.date}`, item.count);
    return map;
  }, [data.people]);

  const nameCell = (program: PortfolioProgramDTO) => (
    <div className="min-w-0">
      {program.sourceHref ? (
        <Link href={program.sourceHref} prefetch={false} className="group flex min-w-0 items-center gap-1 text-sm font-medium text-zinc-900 hover:underline">
          <span className="truncate">{program.name}</span>
          <ArrowUpRight size={13} className="shrink-0 text-zinc-400 group-hover:text-zinc-700" aria-hidden="true" />
        </Link>
      ) : (
        <p className="truncate text-sm font-medium text-zinc-900">{program.name}</p>
      )}
      <p className="truncate text-[11px] text-zinc-500">
        {program.teamLabel ?? "Chưa gán team"}
        {program.sourceKind !== "PROJECT" && <span className="ml-1 text-amber-700">· {program.sourceKind === "BIDDING" ? "Bidding" : "Dự kiến"}</span>}
      </p>
    </div>
  );

  return (
    <div className="mt-4 rounded-[16px] border border-zinc-200/80 bg-white shadow-sm">
      <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 px-4 py-3">
        <p className="text-sm font-semibold text-zinc-900">
          {formatDayMonth(from)} – {formatDayMonth(to)}
          <span className="ml-2 font-normal text-zinc-400">{data.rows.length} dự án</span>
        </p>
        <div className="ml-auto flex rounded-[8px] bg-zinc-100 p-0.5" role="group" aria-label="Kiểu hiển thị">
          {([
            { key: "timeline", label: "Dòng thời gian", icon: GanttChart },
            { key: "list", label: "Danh sách", icon: List },
          ] as const).map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              type="button"
              aria-pressed={mode === key}
              onClick={() => setMode(key)}
              className={`inline-flex items-center gap-1.5 rounded-[7px] px-2.5 py-1 text-xs font-medium ${mode === key ? "bg-white text-zinc-950 shadow-sm" : "text-zinc-500 hover:text-zinc-800"}`}
            >
              <Icon size={14} aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>
      </div>

      {mode === "list" ? (
        <ul className="divide-y divide-zinc-100 px-4">
          {data.rows.map((program) => (
            <li key={program.key} className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:gap-4">
              <div className="min-w-0 flex-1">{nameCell(program)}</div>
              <p className="shrink-0 text-xs text-zinc-600">
                {program.workInterval && formatRange(program.workInterval.start, program.workInterval.end)}
                {program.eventDate && <span className="ml-2 text-zinc-500">{program.workInterval && "· "}<EventCountdown asOf={data.asOf} date={program.eventDate} withDate /></span>}
              </p>
            </li>
          ))}
          {data.rows.length === 0 && <li className="py-10 text-center text-sm text-zinc-500">Không có dự án trong khoảng này</li>}
        </ul>
      ) : (
        <div ref={scrollerRef} className="tf-timeline max-h-[70vh] overflow-auto overscroll-contain" data-testid="company-schedule">
          <div className="relative" style={{ width: `calc(${width}px + var(--tl-left))` }}>
            <div className="sticky top-0 z-40 flex h-10 border-b border-zinc-200 bg-white">
              <div className="sticky left-0 z-10 flex w-[var(--tl-left)] shrink-0 items-end border-r border-zinc-200 bg-white px-3 pb-2 text-xs font-semibold text-zinc-500">Dự án</div>
              <div className="flex shrink-0" style={{ width }}>
                {days.map((day) => (
                  <div
                    key={day}
                    className={`flex shrink-0 flex-col items-center justify-end pb-1 text-[10px] leading-tight ${day === data.asOf ? "font-bold text-brand-700" : isoWeekday(day) >= 6 ? "text-zinc-300" : "text-zinc-500"}`}
                    style={{ width: DW }}
                  >
                    {(Number(day.slice(8)) === 1 || day === from) && <span className="font-semibold text-zinc-700">Th{Number(day.slice(5, 7))}</span>}
                    <span>{Number(day.slice(8))}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="pointer-events-none absolute bottom-0 z-0" style={{ top: 40, left: "var(--tl-left)", width }}>
              {data.asOf >= from && data.asOf <= to && <div className="absolute inset-y-0 w-0.5 bg-brand-400/70" style={{ left: x(data.asOf) + DW / 2 - 1 }} />}
            </div>

            {data.rows.map((program) => {
              const interval = program.workInterval;
              const bar = interval && rangeOverlaps(interval.start, interval.end, from, to) ? {
                start: clamp(interval.start),
                end: clamp(interval.end),
                label: formatRange(interval.start, interval.end),
              } : null;
              return (
                <div key={program.key} className="relative flex border-b border-zinc-100" style={{ height: ROW_H }}>
                  <div className="sticky left-0 z-30 flex w-[var(--tl-left)] shrink-0 items-center border-r border-zinc-200 bg-white px-3">{nameCell(program)}</div>
                  <div className="relative shrink-0" style={{ width }}>
                    {bar && (
                      <div
                        className="absolute top-3 h-5 rounded-[6px] bg-zinc-200"
                        style={{ left: x(bar.start) + 1, width: (diffDays(bar.start, bar.end) + 1) * DW - 2 }}
                        title={`Thời gian làm việc ${bar.label}`}
                      />
                    )}
                    {program.milestones
                      .filter((milestone) => milestone.onDate >= from && milestone.onDate <= to)
                      .map((milestone) => (
                        <span
                          key={milestone.title + milestone.onDate}
                          className={`absolute top-[18px] z-10 h-2.5 w-2.5 rotate-45 ${milestone.isFixed ? "bg-zinc-800" : "border-2 border-zinc-400 bg-white"}`}
                          style={{ left: x(milestone.onDate) + DW / 2 - 5 }}
                          title={`${milestone.title} · ${formatDayMonth(milestone.onDate)}`}
                        />
                      ))}
                    {program.eventDate && program.eventDate >= from && program.eventDate <= to && (
                      <span
                        className="absolute top-2 z-10 flex h-7 w-7 items-center justify-center rounded-full bg-brand-400 text-[#182008] shadow-sm"
                        style={{ left: x(program.eventDate) + DW / 2 - 14 }}
                        title={`Ngày sự kiện ${formatDayMonth(program.eventDate)} · ${countdownLabel(data.asOf, program.eventDate)}`}
                      >
                        <CalendarClock size={14} aria-hidden="true" />
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
            {data.rows.length === 0 && (
              <div className="flex" style={{ height: ROW_H }}>
                <div className="sticky left-0 flex w-[var(--tl-left)] shrink-0 items-center px-3 text-sm text-zinc-500">Không có dự án trong khoảng này</div>
              </div>
            )}

            <div className="flex h-8 border-y border-zinc-200 bg-zinc-50">
              <div className="sticky left-0 z-30 flex w-[var(--tl-left)] shrink-0 items-center border-r border-zinc-200 bg-zinc-50 px-3 text-xs font-semibold text-zinc-600">Số task đang mở</div>
              <div className="shrink-0" style={{ width }} />
            </div>
            {data.people.map((person) => (
              <div key={person.userId} className="flex border-b border-zinc-100" style={{ height: 32 }}>
                <div className="sticky left-0 z-30 flex w-[var(--tl-left)] shrink-0 items-center gap-2 border-r border-zinc-200 bg-white px-3">
                  <Avatar id={person.userId} name={person.name} avatarUrl={person.avatarUrl} className="h-5 w-5 text-[9px]" />
                  <span className="min-w-0 flex-1 truncate text-xs text-zinc-700">{person.name}</span>
                  {person.unplanned > 0 && <span className="shrink-0 text-[10px] text-amber-700">+{person.unplanned} chưa lịch</span>}
                </div>
                <div className="flex shrink-0" style={{ width }}>
                  {days.map((day) => {
                    const count = counts.get(`${person.userId}|${day}`) ?? 0;
                    return (
                      <div
                        key={day}
                        className={`flex shrink-0 items-center justify-center border-l border-white text-[10px] tabular-nums ${
                          count === 0 ? "" : count <= 2 ? "bg-zinc-100 text-zinc-600" : count <= 4 ? "bg-zinc-200 text-zinc-700" : "bg-zinc-300 font-semibold text-zinc-900"
                        }`}
                        style={{ width: DW }}
                        title={count ? `${person.name} · ${formatDayMonth(day)}: ${count} task đang mở` : undefined}
                      >
                        {count || ""}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {data.noDate.length > 0 && (
        <section className="border-t border-zinc-100 px-4 py-3" aria-labelledby="no-date-title">
          <h3 id="no-date-title" className="flex items-center gap-1.5 text-sm font-semibold text-amber-700">
            Chưa có lịch
            <span className="font-normal text-zinc-400">{data.noDate.length}</span>
          </h3>
          <ul className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {data.noDate.map((program) => (
              <li key={program.key} className="rounded-[10px] bg-zinc-50 px-3 py-2">{nameCell(program)}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
