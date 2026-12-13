"use client";

import { useState } from "react";
import { intensityLabels, roleLabels } from "@/lib/workload/forms";
import { resolveEffortTemplate } from "@/lib/workload/templates";
import { WORKLOAD_JOB_LEVELS, WORKLOAD_ROLES, type WorkloadEffortTemplateKey, type WorkloadJobLevel } from "@/lib/workload/types";
import type { WorkloadSettingsCommand, WorkloadSettingsData } from "@/lib/workload/settings";
import { Field, NumberInput, SettingsSection, field, valueLabel } from "./SettingsFields";

type Admin = NonNullable<WorkloadSettingsData["admin"]>;
type Act = (command: WorkloadSettingsCommand, success: string) => void;
const dateOf = (row: { startsOn: string; endsOn: string | null }, on: string) => row.startsOn <= on && (row.endsOn === null || row.endsOn >= on);
const weekdaysText = ["Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy", "Chủ nhật"];
const versionOf = (row: { id: string; version: number } | undefined) => row ? { id: row.id, version: row.version } : null;

function PersonSelect({ options, value, change }: { options: Admin["staff"]; value: string; change: (id: string) => void }) {
  return <select required className={field} value={value} onChange={(e) => change(e.target.value)}><option value="">Chọn người</option>
    {options.map(({ id, name }) => <option value={id} key={id}>{name}</option>)}
  </select>;
}

function StaffSettings({ admin, asOf, act }: { admin: Admin; asOf: string; act: Act }) {
  const [userId, setUserId] = useState("");
  const [effectiveOn, setOn] = useState(asOf);
  const [level, setLevel] = useState<WorkloadJobLevel>("AE");
  const [points, setPoints] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const history = admin.staffHistory.filter((row) => row.userId === userId);
  const overrides = admin.overrides.filter((row) => row.userId === userId);
  const personLevel = history.find((row) => dateOf(row, effectiveOn));
  const capacity = overrides.find((row) => dateOf(row, effectiveOn));
  const identity = { userId, effectiveOn };

  return <SettingsSection title="Lịch sử chức danh và công suất cá nhân">
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Nhân sự"><PersonSelect options={admin.staff} value={userId} change={setUserId} /></Field>
      <Field label="Ngày đổi chức danh hoặc công suất"><input type="date" className={field} value={effectiveOn} onChange={(e) => setOn(e.target.value)} /></Field>
    </div>
    <div className="grid gap-3 sm:grid-cols-2">
      <form className="space-y-2" onSubmit={(e) => {
        e.preventDefault(); act({ kind: "staff", data: { ...identity, expected: versionOf(personLevel), requestKey: crypto.randomUUID(), level } }, "Đã lưu chức danh.");
      }}>
        <Field label="Chức danh mới"><select className={field} value={level} onChange={(e) => setLevel(e.target.value as WorkloadJobLevel)}>{WORKLOAD_JOB_LEVELS.map((key) => <option key={key}>{key}</option>)}</select></Field>
        <button type="submit" disabled={!userId || !effectiveOn} className="tf-button-secondary">Lưu chức danh</button>
        <ul className="space-y-1 text-xs text-zinc-700">{history.map((row) => <li key={row.id}>{row.level} · {row.startsOn}{row.endsOn && ` → ${row.endsOn}`} · v{row.version}</li>)}</ul>
      </form>
      <form className="space-y-2" onSubmit={(e) => {
        e.preventDefault(); act({ kind: "capacity", data: { ...identity, expected: versionOf(capacity), requestKey: crypto.randomUUID(), points, reason } }, "Đã lưu công suất cá nhân.");
      }}>
        <Field label="Điểm công suất cá nhân"><NumberInput value={points} onChange={setPoints} /></Field>
        <Field label="Lý do điều chỉnh công suất"><input required maxLength={1_000} value={reason} onChange={(e) => setReason(e.target.value)} className={field} /></Field>
        <button type="submit" disabled={!userId || !effectiveOn} className="tf-button-secondary">Lưu công suất cá nhân</button>
        <ul className="space-y-1 text-xs text-zinc-700">{overrides.map((row) => <li key={row.id} className="break-words">{valueLabel(row.points)} · {row.startsOn}{row.endsOn && ` → ${row.endsOn}`} · {row.reason} · v{row.version}</li>)}</ul>
      </form>
    </div>
  </SettingsSection>;
}

function RateSettings({ data, act }: { data: WorkloadSettingsData; act: Act }) {
  const [key, setKey] = useState<WorkloadEffortTemplateKey>({ workTypeCode: "", programTypeCode: "GLOBAL", tier: "ANY", role: "LEAD", intensity: "MEDIUM" });
  const [hours, setHours] = useState<number | null>(null);
  const [on, setOn] = useState(data.asOf);
  const [reason, setReason] = useState("");
  const prior = data.templates.find((row) => dateOf(row, on) && row.programTypeCode === key.programTypeCode.trim() &&
    row.workTypeCode === key.workTypeCode.trim() && row.role === key.role && row.intensity === key.intensity && row.tier === key.tier.trim());
  const match = resolveEffortTemplate(data.templates, key, on);
  const source = match.status === "MATCHED" ? data.templates.find(({ id }) => id === match.templateId) : null;
  return <SettingsSection title="Ban hành định mức giờ">
    <form className="space-y-3" onSubmit={(e) => {
      e.preventDefault(); act({ kind: "effort", data: { ...key, hours, reason, expected: versionOf(prior), effectiveFrom: on, requestKey: crypto.randomUUID() } }, "Đã ban hành định mức giờ.");
    }}>
      <div className="grid gap-2 sm:grid-cols-3">
        <Field label="Loại chương trình"><input required className={field} value={key.programTypeCode} onChange={(e) => setKey({ ...key, programTypeCode: e.target.value })} /></Field>
        <Field label="Hạng định mức"><input required className={field} value={key.tier} onChange={(e) => setKey({ ...key, tier: e.target.value })} /></Field>
        <Field label="Mã loại việc"><input required className={field} value={key.workTypeCode} onChange={(e) => setKey({ ...key, workTypeCode: e.target.value })} /></Field>
        <Field label="Vai trò định mức"><select className={field} value={key.role} onChange={(e) => setKey({ ...key, role: e.target.value as typeof key.role })}>{WORKLOAD_ROLES.map((r) => <option key={r} value={r}>{roleLabels[r]}</option>)}</select></Field>
        <Field label="Mức định mức"><select className={field} value={key.intensity} onChange={(e) => setKey({ ...key, intensity: e.target.value as typeof key.intensity })}>{Object.entries(intensityLabels).map(([r, text]) => <option key={r} value={r}>{text}</option>)}</select></Field>
        <Field label="Giờ trên ngày làm"><NumberInput value={hours} onChange={setHours} /></Field>
        <Field label="Ngày hiệu lực định mức"><input required type="date" className={field} value={on} onChange={(e) => setOn(e.target.value)} /></Field>
        <Field label="Lý do ban hành định mức"><input required maxLength={240} className={field} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
      {key.workTypeCode && <p className="text-sm text-zinc-700">{match.status === "MATCHED"
        ? `${match.hoursPerWorkingDay} giờ/ngày từ ${source?.programTypeCode} · ${source?.tier} · v${source?.version}`
        : match.status === "AMBIGUOUS_TEMPLATE" ? "Có nhiều định mức cùng ưu tiên." : valueLabel(null)}</p>}
      <button type="submit" className="tf-button-secondary">Ban hành định mức giờ</button>
    </form>
  </SettingsSection>;
}

function CalendarSettings({ admin, asOf, act }: { admin: Admin; asOf: string; act: Act }) {
  const [projectId, setProjectId] = useState("");
  const [on, setOn] = useState(asOf);
  const [days, setDays] = useState<number[]>([]);
  const [exceptions, setExceptions] = useState<Admin["calendars"][number]["exceptions"]>([]);
  const [reason, setReason] = useState("");
  const versions = admin.calendars.filter((row) => row.projectId === projectId);
  const latest = versions[0];
  function changeProject(id: string) {
    setProjectId(id);
    const active = admin.calendars.filter((row) => row.projectId === id && row.effectiveFrom <= on)
      .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom) || b.version - a.version)[0];
    setDays(active?.weekdays ?? []);
    setExceptions(active?.exceptions ?? []);
  }
  return <SettingsSection title="Lịch làm việc và ngày ngoại lệ">
    <form className="space-y-3" onSubmit={(e) => {
      e.preventDefault();
      act({ kind: "calendar", data: { requestKey: crypto.randomUUID(), projectId, effectiveFrom: on, weekdays: days, exceptions,
        reason, expectedVersion: latest?.version ?? 0 } }, "Đã ban hành lịch làm việc.");
    }}>
      <div className="grid gap-2 sm:grid-cols-3">
        <Field label="Dự án áp lịch"><select required className={field} value={projectId} onChange={(e) => changeProject(e.target.value)}>
          <option value="">Chọn dự án</option>{admin.projects.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select></Field>
        <Field label="Ngày hiệu lực lịch"><input required type="date" className={field} value={on} onChange={(e) => setOn(e.target.value)} /></Field>
        <Field label="Lý do đổi lịch"><input required maxLength={240} className={field} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
      <fieldset className="flex flex-wrap gap-3 text-sm text-zinc-700">
        <legend className="mb-2 text-xs font-medium">Ngày làm việc</legend>
        {weekdaysText.map((label, i) => <label key={label} className="flex items-center gap-1">
          <input type="checkbox" checked={days.includes(i + 1)} onChange={(e) => setDays(e.target.checked ? [...days, i + 1] : days.filter((d) => d !== i + 1))} />{label}
        </label>)}
      </fieldset>
      {exceptions.map((exception, i) => {
        const edit = (patch: Partial<typeof exception>) => setExceptions(exceptions.map((row, j) => i === j ? { ...row, ...patch } : row));
        return <div key={i} className="grid gap-2 sm:grid-cols-4">
          <Field label="Ngày ngoại lệ"><input required type="date" className={field} value={exception.date} onChange={(e) => edit({ date: e.target.value })} /></Field>
          <Field label="Quy định"><select className={field} value={exception.working ? "work" : "off"} onChange={(e) => edit({ working: e.target.value === "work" })}><option value="off">Nghỉ</option><option value="work">Làm việc</option></select></Field>
          <Field label="Tên ngày ngoại lệ"><input className={field} value={exception.label ?? ""} onChange={(e) => edit({ label: e.target.value || null })} /></Field>
          <button type="button" className="tf-button-secondary self-end" onClick={() => setExceptions(exceptions.filter((_, j) => i !== j))}>Bỏ ngày</button>
        </div>;
      })}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="tf-button-secondary" onClick={() => setExceptions([...exceptions, { date: "", working: false, label: null }])}>Thêm ngày ngoại lệ</button>
        <button type="submit" disabled={!days.length} className="tf-button-secondary">Ban hành lịch làm việc</button>
      </div>
      {versions.length > 0 && <ul className="text-sm text-zinc-700">{versions.map((row) => <li key={row.id}>Lịch v{row.version} · {row.effectiveFrom}</li>)}</ul>}
    </form>
  </SettingsSection>;
}

function AccessSettings({ admin, act }: { admin: Admin; act: Act }) {
  const [kind, setKind] = useState<"TEAM_MANAGER" | "PROGRAM_COORDINATOR">("TEAM_MANAGER");
  const [scopeId, setScope] = useState("");
  const [userId, setUser] = useState("");
  const granted = kind === "TEAM_MANAGER"
    ? admin.teamGrants.some((row) => row.teamId === scopeId && row.userId === userId)
    : admin.programGrants.some((row) => row.programId === scopeId && row.userId === userId);
  const options = kind === "TEAM_MANAGER" ? admin.teams : admin.programs;
  return <SettingsSection title="Quyền quản lý đội và điều phối chương trình">
    <form className="grid items-end gap-2 sm:grid-cols-4" onSubmit={(e) => {
      e.preventDefault(); act({ kind: "grant", data: { kind, scopeId, userId, granted: !granted, expectedGranted: granted, requestKey: crypto.randomUUID() } },
        granted ? "Đã thu hồi quyền." : "Đã cấp quyền.");
    }}>
      <Field label="Loại quyền"><select className={field} value={kind} onChange={(e) => { setKind(e.target.value as typeof kind); setScope(""); }}>
        <option value="TEAM_MANAGER">Quản lý đội</option><option value="PROGRAM_COORDINATOR">Điều phối chương trình</option>
      </select></Field>
      <Field label="Phạm vi"><select required className={field} value={scopeId} onChange={(e) => setScope(e.target.value)}>
        <option value="">Chọn phạm vi</option>{options.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
      </select></Field>
      <Field label="Người được cấp"><PersonSelect options={admin.staff} value={userId} change={setUser} /></Field>
      <button type="submit" className="tf-button-secondary">{granted ? "Thu hồi quyền" : "Cấp quyền"}</button>
    </form>
  </SettingsSection>;
}

function LockSettings({ admin, asOf, act }: { admin: Admin; asOf: string; act: Act }) {
  const [month, setMonth] = useState(asOf.slice(0, 7));
  const [reason, setReason] = useState("");
  const lock = admin.locks.find((row) => row.month === month);
  return <SettingsSection title="Khóa và mở kỳ">
    <form className="grid items-end gap-2 sm:grid-cols-3" onSubmit={(e) => {
      e.preventDefault();
      const data = { requestKey: crypto.randomUUID(), month, reason };
      act(lock ? { kind: "reopen", data: { ...data, expectedOpenedAuditId: lock.openedAuditId } } : { kind: "lock", data },
        lock ? "Đã mở lại kỳ." : "Đã khóa kỳ.");
    }}>
      <Field label="Kỳ đối soát"><input required type="month" className={field} value={month} onChange={(e) => setMonth(e.target.value)} /></Field>
      <Field label="Lý do khóa hoặc mở kỳ"><input required maxLength={1_000} className={field} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      <button type="submit" className="tf-button-secondary">{lock ? "Mở lại kỳ" : "Khóa kỳ"}</button>
    </form>
    <ul className="space-y-1 text-sm text-zinc-700">{admin.locks.map((row) => <li key={row.month} className="break-words">{row.month} · Đã khóa · {row.reason}</li>)}</ul>
  </SettingsSection>;
}

export default function SettingsOperations({ data, admin, pending, act }: { data: WorkloadSettingsData; admin: Admin; pending: boolean; act: Act }) {
  return <fieldset className="space-y-3" disabled={pending}>
    <StaffSettings admin={admin} asOf={data.asOf} act={act} />
    <RateSettings data={data} act={act} />
    <CalendarSettings admin={admin} asOf={data.asOf} act={act} />
    <AccessSettings admin={admin} act={act} />
    <LockSettings admin={admin} asOf={data.asOf} act={act} />
  </fieldset>;
}
