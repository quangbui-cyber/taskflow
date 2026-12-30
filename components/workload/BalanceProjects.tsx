"use client";

import Link from "next/link";
import { useState } from "react";
import type { BalanceData, BalanceProject } from "@/lib/workload/balance";
import { formatDayMonth, formatRange } from "@/lib/workload/timelineDates";
import { ParticipationSummary } from "./ParticipationTimeline";
import SupportEditor from "./SupportEditor";
import ScopeEditor from "./ScopeEditor";
import WeeklyReview from "./WeeklyReview";
import ChangeRequests from "./ChangeRequests";

const formatPoints = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 2 });
const sectionTitles = { DELIVERY: "Triển khai", BIDDING: "Đấu thầu" } as const;
const scopeStatus = { UNLINKED: "Chưa liên kết việc", DONE: "Đã xong", OPEN: "Đang mở" } as const;

function points(total: BalanceProject["totals"][number] | undefined) {
  if (!total) return "Chưa có tải";
  const actual = total.load.filter(({ layer }) => layer !== "FORECAST");
  const sum = actual.reduce((current, row) => current + row.knownPoints, 0);
  const text = formatPoints.format(sum) + " điểm";
  return actual.every(({ completePoints }) => completePoints !== null) ? text : text + " đã có · thiếu dữ liệu";
}

export default function BalanceProjects({
  data, filters,
}: { data: BalanceData; filters: { month?: string; team?: string; q?: string; forecast?: string } }) {
  const [mode, setMode] = useState<"project" | "person">("project");
  const [editor, setEditor] = useState<{ kind: "support" | "scope" | "weekly" | "requests"; programId: string } | null>(null);
  const project = editor ? data.rows.find(({ id }) => id === editor.programId) : null;

  return (
    <section className="mt-5 space-y-4" aria-labelledby="balance-title">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="balance-title" className="text-lg font-semibold text-zinc-950">Cân tải</h2>
        <p className="text-sm text-zinc-600">{formatRange(data.from, data.to)} · Cập nhật {formatDayMonth(data.asOf)}</p>
      </div>
      <form action="/workload/balance" className="grid items-end gap-3 rounded-[14px] border border-zinc-200 bg-white p-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_2fr_auto_auto]">
        <label className="min-w-0 text-xs text-zinc-600">Tháng<input name="month" defaultValue={data.from.slice(0, 7)} type="month" className="tf-field mt-1 w-full min-w-0" /></label>
        <label className="min-w-0 text-xs text-zinc-600">Đội<select name="team" defaultValue={filters.team ?? ""} className="tf-field mt-1 w-full"><option value="">Tất cả</option>{data.teams.map(({ id, name }) => <option value={id} key={id}>{name}</option>)}</select></label>
        <label className="min-w-0 text-xs text-zinc-600">Tìm dự án<input name="q" maxLength={120} defaultValue={filters.q ?? ""} type="search" className="tf-field mt-1 w-full" /></label>
        <label className="flex min-h-9 items-center gap-2 text-sm text-zinc-700"><input type="checkbox" name="forecast" value="1" defaultChecked={filters.forecast === "1"} /> Gồm triển khai dự kiến</label>
        <button type="submit" className="tf-button-secondary">Lọc</button>
      </form>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Góc nhìn cân tải">
        <button type="button" className={mode === "project" ? "tf-button-primary" : "tf-button-secondary"} aria-pressed={mode === "project"} onClick={() => setMode("project")}>Theo dự án</button>
        <button type="button" className={mode === "person" ? "tf-button-primary" : "tf-button-secondary"} aria-pressed={mode === "person"} onClick={() => setMode("person")}>Người × tháng</button>
      </div>

      {mode === "project" ? (
        <div className="space-y-3">
          {!data.rows.length && <p className="rounded-[14px] border border-zinc-200 bg-white p-4 text-sm text-zinc-600">Chưa có dự án trong kỳ đã chọn.</p>}
          {data.rows.map((row) => (
            <article key={row.id} aria-labelledby={`balance-project-${row.id}`} className="min-w-0 space-y-4 rounded-[14px] border border-zinc-200 bg-white p-4">
              <div className="flex flex-wrap justify-between gap-3">
                <div className="min-w-0">
                  <h3 id={`balance-project-${row.id}`} className="break-words text-base font-semibold text-zinc-950">{row.href ? <Link href={row.href}>{row.title}</Link> : row.title}</h3>
                  <p className="text-xs text-zinc-600">{[row.team, ...row.phases.map((phase) => sectionTitles[phase])].filter(Boolean).join(" · ")}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {row.href && <button className="tf-button-secondary" type="button" onClick={() => setEditor({ kind: "weekly", programId: row.id })}>Rà soát tuần</button>}
                  {row.href && <button className="tf-button-secondary" type="button" onClick={() => setEditor({ kind: "requests", programId: row.id })}>Yêu cầu đổi</button>}
                  {row.canScope && <button className="tf-button-secondary" type="button" onClick={() => setEditor({ kind: "scope", programId: row.id })}>Mảng việc</button>}
                  {row.canAssign && row.people.some(({ editSegments }) => editSegments.some(({ sizingRole }) => sizingRole === "LEAD")) &&
                    <button className="tf-button-secondary" type="button" onClick={() => setEditor({ kind: "support", programId: row.id })}>Phân công hỗ trợ</button>}
                </div>
              </div>
              <div className="grid gap-4 md:grid-cols-[1fr_2fr_1fr]">
                <div className="min-w-0 space-y-1">
                  <h4 className="text-xs font-semibold text-zinc-700">Tải trong kỳ</h4>
                  <p className="text-sm text-zinc-800">{points(row.totals[0])}</p>
                  {filters.forecast === "1" && <p className="text-xs text-zinc-600">
                    Dự kiến · {formatPoints.format(row.totals[0]?.load.find(({ layer }) => layer === "FORECAST")?.knownPoints ?? 0)} điểm đã có
                  </p>}
                </div>
                <div className="min-w-0 space-y-2">
                  <h4 className="text-xs font-semibold text-zinc-700">Phân công</h4>
                  {row.people.length ? <ul className="grid gap-2 sm:grid-cols-2">{row.people.map((person) => <ParticipationSummary key={person.id} person={person} />)}</ul>
                    : <p className="text-sm text-zinc-600">Chưa có người phụ trách.</p>}
                </div>
                {row.milestones.length > 0 && <div className="min-w-0 space-y-2">
                  <h4 className="text-xs font-semibold text-zinc-700">Mốc sắp tới</h4>
                  <ul className="space-y-1 text-sm text-zinc-700">{row.milestones.map((mark, i) => <li className="break-words" key={i}>{formatDayMonth(mark.on)} · {mark.label}</li>)}</ul>
                </div>}
              </div>
              {(row.scopes.length > 0 || row.signals.length > 0) && (
                <div className="grid gap-4 border-t border-zinc-100 pt-3 md:grid-cols-2">
                  {!!row.scopes.length && <div className="min-w-0 space-y-2">
                    <h4 className="text-xs font-semibold text-zinc-700">Mảng việc</h4>
                    <ul className="space-y-1 text-sm text-zinc-700">{row.scopes.map((scope) => <li key={scope.id} className="break-words">{scope.title} · {scopeStatus[scope.state]}{scope.taskCount ? ` · ${scope.taskCount} việc` : ""}</li>)}</ul>
                  </div>}
                  {!!row.signals.length && <div className="min-w-0 space-y-2">
                    <h4 className="text-xs font-semibold text-zinc-700">Cần bàn</h4>
                    <ul className="space-y-1 text-sm text-zinc-700">{row.signals.map((signal, i) => <li key={i} className="break-words">{signal.reason} · {signal.name} · {formatDayMonth(signal.on)}</li>)}</ul>
                  </div>}
                </div>
              )}
            </article>
          ))}
        </div>
      ) : (
        <ul className="divide-y divide-zinc-100 rounded-[14px] border border-zinc-200 bg-white">
          {!data.personal.length && <li className="p-4 text-sm text-zinc-600">Chưa có phân công trong kỳ đã chọn.</li>}
          {data.personal.map(({ userId, name, periods }) => <li key={userId} className="flex flex-wrap justify-between gap-3 p-4">
            <span className="min-w-0 break-words text-sm font-medium">{name}</span>
            <span className="text-sm text-zinc-700">{points(periods[0])} · {periods[0]?.utilization != null
              ? new Intl.NumberFormat("vi-VN", { style: "percent", maximumFractionDigits: 1 }).format(periods[0].utilization)
              : "Chưa đủ dữ liệu công suất"}</span>
          </li>)}
        </ul>
      )}

      {editor?.kind === "support" && project?.canAssign && <SupportEditor key={project.id} project={project} data={data} onClose={() => setEditor(null)} />}
      {editor?.kind === "weekly" && project?.href && <WeeklyReview key={project.id} project={project} onClose={() => setEditor(null)} onAdjust={() => setEditor({ kind: "support", programId: project.id })} />}
      {editor?.kind === "requests" && project?.href && <ChangeRequests key={project.id} project={project} today={data.asOf} onClose={() => setEditor(null)} />}
      {editor?.kind === "scope" && project?.canScope && <ScopeEditor key={project.id} project={project} onClose={() => setEditor(null)} />}
    </section>
  );
}
