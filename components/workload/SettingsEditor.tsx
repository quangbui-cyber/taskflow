"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { mutateWorkloadSettingsAction } from "@/app/workload/actions";
import type { WorkloadSettingsCommand, WorkloadSettingsData } from "@/lib/workload/settings";
import { intensityLabels, roleLabels } from "@/lib/workload/forms";
import { WORKLOAD_JOB_LEVELS, WORKLOAD_PHASES, WORKLOAD_ROLES, type WorkloadPolicyPayload } from "@/lib/workload/types";
import { formatDayMonth } from "@/lib/workload/timelineDates";
import SettingsOperations from "./SettingsOperations";
import BalanceDialog from "./BalanceDialog";

const phases = { BIDDING: "Đấu thầu", DELIVERY: "Triển khai" } as const;
const initial: WorkloadPolicyPayload = {
  monthlyPoints: [], actualCapacity: [], calendarVersionIds: [], hoursToPoints: null, staffing: { allowedLevels: [] }, onboardingTemplates: [],
};

import { Field, NumberInput, SettingsSection, field, valueLabel } from "./SettingsFields";

function PublishedSettings({ data }: { data: WorkloadSettingsData }) {
  return <div className="grid gap-3 md:grid-cols-2">
    <SettingsSection title="Chính sách hiện hành">
      <p className="text-sm text-zinc-700">{data.version ? `Phiên bản ${data.version}` : "Chưa ban hành chính sách"}</p>
      <p className="text-sm text-zinc-700">Quy đổi giờ sang điểm · {valueLabel(data.policy?.hoursToPoints)}</p>
      <ul className="space-y-1 text-sm text-zinc-700">{data.policy?.monthlyPoints.map((row) => <li key={[row.tier, row.phase, row.sizingRole, row.intensity].join(":")}>
        {row.tier} · {phases[row.phase]} · {roleLabels[row.sizingRole]} · {intensityLabels[row.intensity]} · {valueLabel(row.points)}
      </li>)}</ul>
      {!!data.policy?.actualCapacity.length && <ul className="space-y-1 text-sm text-zinc-700" aria-label="Công suất chuẩn">{data.policy.actualCapacity.map((row) => <li key={row.level + row.month}>
        {row.level} · {row.month} · {valueLabel(row.points)}
      </li>)}</ul>}
      {!!data.versions.length && <details className="text-sm text-zinc-700">
        <summary className="cursor-pointer">Lịch sử ban hành</summary>
        <ul className="mt-1">{data.versions.map(({ version, from }) => <li key={version}>Phiên bản {version} · {from}</li>)}</ul>
      </details>}
    </SettingsSection>
    <SettingsSection title="Định mức giờ theo việc">
      {data.templates.length ? <ul className="max-h-64 space-y-1 overflow-y-auto text-sm text-zinc-700">
        {data.templates.map((row) => <li key={row.id} className="break-words">
          {row.programTypeCode} · {row.tier} · {row.workTypeCode} · {roleLabels[row.role]} · {intensityLabels[row.intensity]} · {valueLabel(row.hoursPerWorkingDay)}
          {row.hoursPerWorkingDay != null && " giờ/ngày làm"} · v{row.version} · {row.startsOn}{row.endsOn && ` → ${row.endsOn}`}
        </li>)}
      </ul> : <p className="text-sm text-zinc-600">Chưa cấu hình định mức.</p>}
    </SettingsSection>
  </div>;
}

export default function SettingsEditor({ data }: { data: WorkloadSettingsData }) {
  const router = useRouter();
  const admin = data.admin;
  const draft = admin?.draft;
  const [policy, setPolicy] = useState<WorkloadPolicyPayload>(draft?.payload ?? data.policy ?? initial);
  const [effectiveFrom, setEffectiveFrom] = useState(draft?.effectiveFrom ?? data.asOf);
  const [dirty, setDirty] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [pending, start] = useTransition();
  const version = draft?.version ?? 0;

  function change<S extends keyof WorkloadPolicyPayload>(section: S, value: WorkloadPolicyPayload[S]) {
    setDirty(true);
    setPolicy((current) => ({ ...current, [section]: value }));
  }

  function act(command: WorkloadSettingsCommand, success: string, then?: () => void) {
    setError("");
    setMessage("");
    start(async () => {
      try {
        const result = await mutateWorkloadSettingsAction(command);
        if (!result.ok) {
          setError(result.message);
          if (result.code === "STALE") router.refresh();
          return;
        }
        then?.();
        setMessage(success);
        router.refresh();
      } catch { setError("Chưa lưu được cấu hình."); }
    });
  }

  return <div className="mt-5 space-y-4 pb-16">
    <div className="flex flex-wrap items-baseline gap-x-3">
      <h2 className="text-lg font-semibold text-zinc-950">Cấu hình Workload</h2>
      <p className="text-sm text-zinc-600">Áp dụng ngày {formatDayMonth(data.asOf)}</p>
    </div>
    <PublishedSettings data={data} />
    {(error || message) && <p className={error ? "text-sm text-red-700" : "text-sm text-emerald-700"} role={error ? "alert" : "status"}>{error || message}</p>}
    {admin && <>
      <form className="space-y-3" onSubmit={(e) => {
        e.preventDefault();
        act({ kind: "save", data: { requestKey: crypto.randomUUID(), expectedVersion: version, effectiveFrom, payload: policy } },
          "Đã lưu bản nháp.", () => setDirty(false));
      }}>
        <fieldset disabled={pending} className="min-w-0 space-y-3">
          <SettingsSection title="Bản nháp chính sách">
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Ngày hiệu lực"><input type="date" required className={field} value={effectiveFrom} onChange={(e) => { setDirty(true); setEffectiveFrom(e.target.value); }} /></Field>
              <Field label="Điểm trên mỗi giờ"><NumberInput value={policy.hoursToPoints} onChange={(points) => change("hoursToPoints", points)} /></Field>
              <Field label="Số ngày nhắc chờ duyệt"><NumberInput integer value={policy.approvalWaitDays} onChange={(days) => change("approvalWaitDays", days)} /></Field>
            </div>
            <fieldset className="flex flex-wrap gap-3 text-sm text-zinc-700">
              <legend className="mb-1 text-xs font-medium">Cấp được dùng để bố trí</legend>
              {WORKLOAD_JOB_LEVELS.map((level) => <label className="flex items-center gap-1.5" key={level}>
                <input type="checkbox" checked={policy.staffing.allowedLevels.includes(level)} onChange={(e) =>
                  change("staffing", { allowedLevels: e.target.checked ? [...policy.staffing.allowedLevels, level] : policy.staffing.allowedLevels.filter((row) => row !== level) })}
                />{level}
              </label>)}
            </fieldset>
          </SettingsSection>
          <SettingsSection title="Định mức điểm theo tháng">
            {policy.monthlyPoints.map((row, i) => {
              const edit = (patch: Partial<typeof row>) => change("monthlyPoints", policy.monthlyPoints.map((item, j) => i === j ? { ...item, ...patch } : item));
              return <div key={i} className="grid gap-2 rounded-[10px] border border-zinc-100 p-3 sm:grid-cols-3 lg:grid-cols-6">
                <Field label="Hạng"><input required className={field} value={row.tier} onChange={(e) => edit({ tier: e.target.value })} /></Field>
                <Field label="Giai đoạn"><select className={field} value={row.phase} onChange={(e) => edit({ phase: e.target.value as typeof row.phase })}>{WORKLOAD_PHASES.map((key) => <option value={key} key={key}>{phases[key]}</option>)}</select></Field>
                <Field label="Vai trò"><select className={field} value={row.sizingRole} onChange={(e) => edit({ sizingRole: e.target.value as typeof row.sizingRole })}>{WORKLOAD_ROLES.map((key) => <option value={key} key={key}>{roleLabels[key]}</option>)}</select></Field>
                <Field label="Mức"><select className={field} value={row.intensity} onChange={(e) => edit({ intensity: e.target.value as typeof row.intensity })}>{Object.entries(intensityLabels).map(([key, text]) => <option value={key} key={key}>{text}</option>)}</select></Field>
                <Field label="Điểm tháng"><NumberInput value={row.points} onChange={(points) => edit({ points })} /></Field>
                <button type="button" className="tf-button-secondary self-end" onClick={() => change("monthlyPoints", policy.monthlyPoints.filter((_, j) => i !== j))}>Bỏ dòng</button>
              </div>;
            })}
            <button type="button" className="tf-button-secondary" onClick={() => change("monthlyPoints", [...policy.monthlyPoints, { tier: "", phase: "DELIVERY", sizingRole: "LEAD", intensity: "MEDIUM", points: null }])}>Thêm định mức điểm</button>
          </SettingsSection>
          <SettingsSection title="Mẫu nhu cầu theo cấp">
            {(policy.demandTemplates ?? []).map((row, i) => {
              const edit = (patch: Partial<typeof row>) => change("demandTemplates", policy.demandTemplates?.map((item, j) => i === j ? { ...item, ...patch } : item));
              return <div key={i} className="grid gap-2 rounded-[10px] border border-zinc-100 p-3 sm:grid-cols-3 lg:grid-cols-6">
                <Field label="Loại dự án của mẫu"><input required className={field} value={row.programTypeCode} onChange={(e) => edit({ programTypeCode: e.target.value })} /></Field>
                <Field label="Hạng của mẫu"><input required className={field} value={row.tier} onChange={(e) => edit({ tier: e.target.value })} /></Field>
                <Field label="Giai đoạn của mẫu"><select className={field} value={row.phase} onChange={(e) => edit({ phase: e.target.value as typeof row.phase })}>{WORKLOAD_PHASES.map((key) => <option value={key} key={key}>{phases[key]}</option>)}</select></Field>
                <Field label="Cấp của mẫu"><select className={field} value={row.level} onChange={(e) => edit({ level: e.target.value as typeof row.level })}>{WORKLOAD_JOB_LEVELS.map((key) => <option key={key}>{key}</option>)}</select></Field>
                <Field label="Điểm mỗi dự án"><NumberInput value={row.points} onChange={(points) => edit({ points })} /></Field>
                <button type="button" className="tf-button-secondary self-end" onClick={() => change("demandTemplates", policy.demandTemplates?.filter((_, j) => i !== j))}>Bỏ dòng</button>
              </div>;
            })}
            <button type="button" className="tf-button-secondary" onClick={() => change("demandTemplates", [...(policy.demandTemplates ?? []), { programTypeCode: "", tier: "", phase: "DELIVERY", level: "AE", points: null }])}>Thêm mẫu nhu cầu</button>
          </SettingsSection>
          <SettingsSection title="Công suất tháng theo cấp">
            {policy.actualCapacity.map((row, i) => {
              const edit = (patch: Partial<typeof row>) => change("actualCapacity", policy.actualCapacity.map((item, j) => i === j ? { ...item, ...patch } : item));
              return <div key={i} className="grid gap-2 rounded-[10px] border border-zinc-100 p-3 sm:grid-cols-4">
                <Field label="Cấp công suất"><select className={field} value={row.level} onChange={(e) => edit({ level: e.target.value as typeof row.level })}>{WORKLOAD_JOB_LEVELS.map((key) => <option key={key}>{key}</option>)}</select></Field>
                <Field label="Tháng công suất"><input type="month" required className={field} value={row.month} onChange={(e) => edit({ month: e.target.value })} /></Field>
                <Field label="Điểm công suất"><NumberInput value={row.points} onChange={(points) => edit({ points })} /></Field>
                <button type="button" className="tf-button-secondary self-end" onClick={() => change("actualCapacity", policy.actualCapacity.filter((_, j) => i !== j))}>Bỏ dòng</button>
              </div>;
            })}
            <button type="button" className="tf-button-secondary" onClick={() => change("actualCapacity", [...policy.actualCapacity, { level: "AE", month: effectiveFrom.slice(0, 7), points: null }])}>Thêm công suất tháng</button>
          </SettingsSection>
          <SettingsSection title="Mẫu làm quen theo tháng">
            {policy.onboardingTemplates.map((row, i) => {
              const edit = (next: typeof row) => change("onboardingTemplates", policy.onboardingTemplates.map((item, j) => i === j ? next : item));
              const modern = "templateId" in row;
              return <div key={i} className="grid gap-2 rounded-[10px] border border-zinc-100 p-3 sm:grid-cols-3 lg:grid-cols-5">
                <Field label="Mã mẫu"><input className={field} value={modern ? row.templateId : ""} onChange={(e) => edit({ templateId: e.target.value, level: row.level, monthOffset: row.monthOffset, expectedCapacity: modern ? row.expectedCapacity : row.capacity })} /></Field>
                <Field label="Cấp làm quen"><select className={field} value={row.level} onChange={(e) => edit({ ...row, level: e.target.value as typeof row.level })}>{WORKLOAD_JOB_LEVELS.map((key) => <option key={key}>{key}</option>)}</select></Field>
                <Field label="Tháng thứ"><NumberInput integer value={row.monthOffset} onChange={(offset) => { if (offset != null) edit({ ...row, monthOffset: offset }); }} /></Field>
                <Field label="Công suất dự kiến"><NumberInput value={modern ? row.expectedCapacity : row.capacity} onChange={(capacity) => edit(modern ? { ...row, expectedCapacity: capacity } : { ...row, capacity })} /></Field>
                <button type="button" className="tf-button-secondary self-end" onClick={() => change("onboardingTemplates", policy.onboardingTemplates.filter((_, j) => j !== i))}>Bỏ dòng</button>
              </div>;
            })}
            <button type="button" className="tf-button-secondary" onClick={() => change("onboardingTemplates", [...policy.onboardingTemplates, { templateId: "", level: "AE", monthOffset: 0, expectedCapacity: null }])}>Thêm dòng làm quen</button>
          </SettingsSection>
          {!!admin.calendars.length && <SettingsSection title="Lịch tham chiếu trong chính sách">
            <div className="grid gap-2 text-sm sm:grid-cols-2">{admin.calendars.map((calendar) => <label key={calendar.id} className="flex items-center gap-2">
              <input type="checkbox" checked={policy.calendarVersionIds.includes(calendar.id)} onChange={(e) => change("calendarVersionIds", e.target.checked
                ? [...policy.calendarVersionIds, calendar.id] : policy.calendarVersionIds.filter((id) => id !== calendar.id))} />
              {admin.projects.find(({ id }) => id === calendar.projectId)?.name} · v{calendar.version} · {calendar.effectiveFrom}
            </label>)}</div>
          </SettingsSection>}
          <div className="flex flex-wrap gap-2">
            <button className="tf-button-primary" type="submit">Lưu bản nháp</button>
            <button className="tf-button-secondary" type="button" disabled={!draft || draft.published || dirty} onClick={() => setPublishOpen(true)}>Ban hành bản nháp</button>
          </div>
        </fieldset>
      </form>
      {publishOpen && draft && <BalanceDialog title="Ban hành chính sách" onClose={() => setPublishOpen(false)}>
        <p className="text-sm text-zinc-700">Bản nháp v{draft.version} · Có hiệu lực {draft.effectiveFrom}</p>
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <button className="tf-button-secondary" type="button" onClick={() => setPublishOpen(false)}>Quay lại</button>
          <button className="tf-button-primary" type="button" disabled={pending} onClick={() =>
            act({ kind: "publish", data: { requestKey: crypto.randomUUID(), expectedVersion: version } },
              "Đã ban hành chính sách.", () => setPublishOpen(false))
          }>Xác nhận ban hành</button>
        </div>
      </BalanceDialog>}
      <SettingsOperations data={data} admin={admin} pending={pending} act={act} />
    </>}
  </div>;
}
