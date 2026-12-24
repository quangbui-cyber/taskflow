"use client";

import Link from "next/link";
import { useState } from "react";
import type { LevelsData } from "@/lib/workload/levels";
import DemandPlanEditor from "./DemandPlanEditor";
import ResourceScenarioEditor from "./ResourceScenarioEditor";
import { Field, field } from "./SettingsFields";

const numbers = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 2 });
const fmt = (value: number | null) => value === null ? "Thiếu dữ liệu" : numbers.format(value);
const labels = { CONFIRMED: "Đã có triển khai", BIDDING: "Đấu thầu", FORECAST: "Dự kiến", UNMATCHED_PLAN: "Kế hoạch chưa có nguồn" } as const;
type PlanKey = LevelsData["planKeys"][number];

export default function LevelsGrid({ data, month, monthTo, team, forecast }: { data: LevelsData; month: string; monthTo: string; team: string; forecast: boolean }) {
  const [editor, setEditor] = useState<{ kind: "demand"; initial?: PlanKey } | { kind: "scenario" } | null>(null);
  return <div className="mt-5 space-y-4">
    <div className="flex flex-wrap justify-between gap-2">
      <h2 className="text-lg font-semibold text-zinc-950">Nhu cầu theo cấp</h2>
      {data.canManage && <div className="flex flex-wrap gap-2">
        <button className="tf-button-secondary" type="button" onClick={() => setEditor({ kind: "demand" })}>Khối lượng kế hoạch tháng</button>
        <button className="tf-button-secondary" type="button" onClick={() => setEditor({ kind: "scenario" })}>Phương án nguồn lực</button>
      </div>}
    </div>
    <form action="/workload/levels" className="grid items-end gap-2 rounded-[14px] border border-zinc-200 bg-white p-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1fr_auto_auto]">
      <Field label="Từ tháng"><input type="month" name="month" defaultValue={month} required className={field} /></Field>
      <Field label="Đến tháng"><input type="month" name="monthTo" defaultValue={monthTo} className={field} /></Field>
      <Field label="Đội"><select name="team" defaultValue={team} className={field}><option value="">Toàn công ty</option>{data.teams.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</select></Field>
      <label className="flex min-h-9 items-center gap-2 text-sm"><input name="forecast" type="checkbox" value="1" defaultChecked={forecast} /> Gồm triển khai dự kiến</label>
      <button type="submit" className="tf-button-secondary">Lọc</button>
    </form>
    {data.months.map((row) => <section key={row.month} className="min-w-0 space-y-3 rounded-[14px] border border-zinc-200 bg-white p-4">
      <header className="flex flex-wrap justify-between gap-2">
        <h3 className="text-base font-semibold">Tháng {row.month}</h3>
        <p className="text-sm text-zinc-700">Số dự án có công việc trong tháng · {row.projectCount}</p>
      </header>
      <p className="text-sm text-zinc-700">Tổng kế hoạch {row.plan.goal} · Đã xác nhận nguồn {row.plan.matched} · Chưa có nguồn {row.plan.unmatched}</p>
      {!!data.planKeys.filter((key) => key.month === row.month).length && <div className="flex flex-wrap gap-2">
        {data.planKeys.filter((key) => key.month === row.month).map((key) => <button className="tf-button-secondary" type="button" key={key.id}
          onClick={() => setEditor({ kind: "demand", initial: key })}>{key.programTypeCode} · {key.tier} · {key.phase === "BIDDING" ? "Đấu thầu" : "Triển khai"}</button>)}
      </div>}
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {row.levels.map((entry) => <article key={entry.level} className="min-w-0 space-y-2 rounded-[10px] border border-zinc-100 bg-zinc-50 p-3">
          <h4 className="text-sm font-semibold">{entry.level}</h4>
          <dl className="space-y-1 text-xs text-zinc-700">
            {Object.entries(entry.demand).filter(([key]) => forecast || key !== "FORECAST").map(([key, value]) => <div key={key} className="flex flex-wrap justify-between gap-x-2">
              <dt>{labels[key as keyof typeof labels]}</dt><dd>{fmt(value.points)}{!value.complete && " đã có · thiếu dữ liệu"}</dd>
            </div>)}
            <div className="flex flex-wrap justify-between gap-x-2 border-t border-zinc-200 pt-2"><dt>Công suất thực</dt><dd>{fmt(entry.capacity)}</dd></div>
            <div className="flex flex-wrap justify-between gap-x-2"><dt>Chênh lệch nhu cầu và cung</dt><dd>{fmt(entry.gap)}</dd></div>
            {entry.mismatches > 0 && <div className="flex flex-wrap justify-between gap-x-2"><dt>Phân công lệch cấp</dt><dd>{entry.mismatches}</dd></div>}
          </dl>
        </article>)}
      </div>
    </section>)}
    {!!data.sources.length && <details className="rounded-[14px] border border-zinc-200 bg-white p-4 text-sm text-zinc-700">
      <summary className="cursor-pointer font-semibold">Chương trình có nguồn</summary>
      <ul className="mt-2 space-y-1">{data.sources.map((source) => <li className="break-words" key={source.programId}>
        {source.href ? <Link href={source.href} className="underline">{source.name}</Link> : source.name}
      </li>)}</ul>
    </details>}
    {editor?.kind === "demand" && <DemandPlanEditor initial={editor.initial} team={editor.initial?.teamId ?? team} month={editor.initial?.month ?? month} onClose={() => setEditor(null)} />}
    {editor?.kind === "scenario" && <ResourceScenarioEditor team={team} month={month} data={data} onClose={() => setEditor(null)} />}
  </div>;
}
