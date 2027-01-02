"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { mutateScenarioAction, readResourceScenariosAction, readScenarioBaselineAction } from "@/app/workload/actions";
import type { LevelsData } from "@/lib/workload/levels";
import { WORKLOAD_JOB_LEVELS, type WorkloadJobLevel } from "@/lib/workload/types";
import BalanceDialog from "./BalanceDialog";
import { Field, NumberInput, field, valueLabel } from "./SettingsFields";

type Result = Extract<Awaited<ReturnType<typeof readResourceScenariosAction>>, { ok: true }>["value"];
type Case = Result["scenarios"][number];
type Line = Case["lines"][number];
type Baseline = Extract<Awaited<ReturnType<typeof readScenarioBaselineAction>>, { ok: true }>["value"];
const labels = { REALLOCATION: "Điều phối", ADDITION: "Bổ sung công suất", HIRE: "Tuyển bổ sung" } as const;
const monthsFormat = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 2 });
const numberLabel = (points: number | null) => points === null ? valueLabel(null) : monthsFormat.format(points) + " điểm";

export default function ResourceScenarioEditor({ team, month, data, onClose }: {
  team: string; month: string; data: LevelsData; onClose: () => void;
}) {
  const router = useRouter();
  const [result, setResult] = useState<Result | null>(null);
  const [name, setName] = useState("");
  const [id, setId] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [pending, start] = useTransition();
  const current = result?.scenarios.find((row) => row.id === id) ?? result?.scenarios[0];

  useEffect(() => {
    let active = true;
    void readResourceScenariosAction(team).then((rows) => {
      if (!active) return;
      if (rows.ok) setResult(rows.value);
      else setError(rows.message);
    }).catch(() => { if (active) setError("Chưa tải được phương án."); });
    return () => { active = false; };
  }, [team]);

  function act(command: Parameters<typeof mutateScenarioAction>[0], success: string) {
    setError("");
    setMessage("");
    start(async () => {
      try {
        const saved = await mutateScenarioAction(command);
        if (saved.ok) { setId(saved.value.id); setMessage(success); router.refresh(); }
        else setError(saved.message);
        const updated = await readResourceScenariosAction(team);
        if (updated.ok) setResult(updated.value);
      } catch { setError("Chưa cập nhật được phương án."); }
    });
  }

  return <BalanceDialog title="Phương án nguồn lực" onClose={onClose}>
    <div className="space-y-4">
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {message && <p role="status" className="text-sm text-emerald-700">{message}</p>}
      <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => {
        e.preventDefault();
        act({ kind: "save", input: { scenarioId: null, teamId: team, name, expectedVersion: 0, requestKey: crypto.randomUUID() } }, "Đã tạo phương án.");
      }}>
        <Field label="Tên phương án"><input className={field} required maxLength={160} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <button type="submit" disabled={pending || !result} className="tf-button-primary">Tạo phương án</button>
      </form>
      {current && <div className="space-y-4">
        <Field label="Phương án đang xem"><select className={field} value={current.id} onChange={(e) => setId(e.target.value)}>{result?.scenarios.map((row) =>
          <option key={row.id} value={row.id}>{row.name}</option>)}</select></Field>
        {current.lines.map((row) => <ScenarioLine key={current.id + row.id} row={row} current={current} data={data} pending={pending} act={act} />)}
        <AddLine key={current.id} current={current} data={data} month={month} pending={pending} act={act} />
      </div>}
    </div>
  </BalanceDialog>;
}

type Call = (command: Parameters<typeof mutateScenarioAction>[0], success: string) => void;
function AddLine({ current, data, month, pending, act }: { current: Case; data: LevelsData; month: string; pending: boolean; act: Call }) {
  const [kind, setKind] = useState<keyof typeof labels>("HIRE");
  const [level, setLevel] = useState<WorkloadJobLevel>("AE");
  const [ready, setReady] = useState(month);
  const [template, setTemplate] = useState("");
  const [person, setPerson] = useState("");
  const [assumptions, setAssumptions] = useState("");
  return <form className="space-y-2 rounded-[10px] border border-zinc-200 p-3" onSubmit={(e) => {
    e.preventDefault();
    act({ kind: "line", input: { scenarioId: current.id, expectedVersion: current.version, requestKey: crypto.randomUUID(),
      kind, level, readyMonth: ready, templateKey: template || null, existingUserId: kind === "HIRE" ? null : person || null, assumptions } }, "Đã thêm dòng dự kiến.");
  }}>
    <h4 className="text-sm font-semibold">Dòng công suất dự kiến</h4>
    <fieldset disabled={pending} className="grid gap-2 sm:grid-cols-2">
      <Field label="Loại phương án"><select className={field} value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>{Object.entries(labels).map(([key, text]) => <option key={key} value={key}>{text}</option>)}</select></Field>
      <Field label="Cấp dự kiến"><select className={field} value={level} onChange={(e) => setLevel(e.target.value as WorkloadJobLevel)}>{WORKLOAD_JOB_LEVELS.map((row) => <option key={row}>{row}</option>)}</select></Field>
      <Field label="Tháng sẵn sàng"><input type="month" required value={ready} onChange={(e) => setReady(e.target.value)} className={field} /></Field>
      <Field label="Mẫu làm quen"><select className={field} value={template} onChange={(e) => setTemplate(e.target.value)}><option value="">Chưa chọn mẫu</option>{data.templateKeys.map((key) => <option key={key}>{key}</option>)}</select></Field>
      {kind !== "HIRE" && <Field label="Người điều phối hoặc bổ sung"><select className={field} value={person} onChange={(e) => setPerson(e.target.value)} required={kind === "REALLOCATION"}><option value="">Chọn người</option>{data.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>}
      <Field label="Giả định"><input required className={field} maxLength={2_000} value={assumptions} onChange={(e) => setAssumptions(e.target.value)} /></Field>
    </fieldset>
    <button type="submit" disabled={pending} className="tf-button-secondary">Thêm dòng dự kiến</button>
  </form>;
}

function ScenarioLine({ row, current, data, pending, act }: { row: Line; current: Case; data: LevelsData; pending: boolean; act: Call }) {
  const [month, setMonth] = useState(row.months[0]?.month ?? row.readyMonth);
  const [estimate, setEstimate] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [editing, setEditing] = useState(false);
  const [realizing, setRealizing] = useState(false);
  const [userId, setUserId] = useState("");
  const [on, setOn] = useState(row.readyMonth + "-01");
  const [actual, setActual] = useState<number | null>(null);
  const [actualReason, setActualReason] = useState("");
  const [baseline, setBaseline] = useState<{ for: string; capacity: Baseline } | null>(null);
  const [error, setError] = useState("");
  const [reading, start] = useTransition();
  const baselineKey = userId + ":" + on;
  const common = { scenarioId: current.id, lineId: row.id, expectedVersion: current.version };
  const queued = row.pendingRealization as { effectiveOn?: string } | null;
  const draft = row.months.find((item) => item.month === on.slice(0, 7));
  function readBaseline() {
    setError("");
    start(async () => {
      try {
        const response = await readScenarioBaselineAction({ scenarioId: current.id, userId, on });
        if (response.ok) setBaseline({ for: baselineKey, capacity: response.value });
        else setError(response.message);
      } catch { setError("Chưa đối chiếu được công suất hiện tại."); }
    });
  }
  return <article className="space-y-2 rounded-[10px] border border-zinc-200 p-3">
    <h4 className="text-sm font-semibold">{labels[row.kind]} · {row.level} · {row.readyMonth}</h4>
    <p className="break-words text-sm text-zinc-700">{row.assumptions}{row.templateKey && ` · Mẫu ${row.templateKey}`}</p>
    <ul className="space-y-1 text-sm text-zinc-700">{row.months.map((item) => <li key={item.month} className="break-words">
      {item.month} · Dự kiến {numberLabel(item.points)}{item.realized && ` · Còn dự kiến ${numberLabel(item.projectedRemaining)} · Đã xác nhận ${numberLabel(item.realized.pointsInMonth)} từ ${item.realized.on}`}
    </li>)}</ul>
    {queued?.effectiveOn && <p className="text-xs text-zinc-600">Đề nghị xác nhận · {queued.effectiveOn}</p>}
    <div className="flex flex-wrap gap-2">
      <button className="tf-button-secondary" type="button" onClick={() => setEditing(!editing)} aria-expanded={editing}>Chỉnh công suất dự kiến</button>
      <button className="tf-button-secondary" type="button" onClick={() => setRealizing(!realizing)} aria-expanded={realizing}>Đối chiếu người thật</button>
    </div>
    {editing && <form className="grid gap-2 sm:grid-cols-2" onSubmit={(e) => {
      e.preventDefault();
      act({ kind: "month", input: { ...common, month, points: estimate, reason, requestKey: crypto.randomUUID() } }, "Đã lưu công suất dự kiến.");
    }}>
      <Field label="Tháng điều chỉnh"><input type="month" required className={field} value={month} onChange={(e) => setMonth(e.target.value)} /></Field>
      <Field label="Công suất dự kiến"><NumberInput value={estimate} onChange={setEstimate} /></Field>
      <Field label="Lý do đổi dự kiến"><input className={field} required maxLength={160} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      <button className="tf-button-secondary self-end" disabled={pending} type="submit">Lưu công suất dự kiến</button>
    </form>}
    {realizing && <form className="space-y-2 border-t border-zinc-100 pt-2" onSubmit={(e) => {
      e.preventDefault();
      if (baseline?.for !== baselineKey || actual === null) return;
      const capacity = baseline.capacity;
      act({ kind: data.canRealize ? "realize" : "request", input: { ...common, requestKey: crypto.randomUUID(), userId, effectiveOn: on,
        actualCapacity: actual, expectedCapacity: capacity ? { id: capacity.id, version: capacity.version } : null, reason: actualReason } },
        data.canRealize ? "Đã xác nhận công suất thực." : "Đã gửi đề nghị xác nhận.");
    }}>
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label="Hồ sơ người thật"><select required className={field} value={userId} onChange={(e) => setUserId(e.target.value)}><option value="">Chọn người</option>{data.people.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select></Field>
        <Field label="Ngày hiệu lực thực"><input required type="date" className={field} value={on} onChange={(e) => setOn(e.target.value)} /></Field>
        <Field label="Điểm công suất thực"><NumberInput value={actual} onChange={setActual} /></Field>
        <Field label="Lý do xác nhận công suất"><input required maxLength={160} className={field} value={actualReason} onChange={(e) => setActualReason(e.target.value)} /></Field>
      </div>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {baseline?.for === baselineKey && <p className="text-sm text-zinc-700">Dự kiến tháng · {numberLabel(draft?.points ?? null)}. Công suất hiện tại · {numberLabel(baseline.capacity?.points ?? null)}.</p>}
      <div className="flex flex-wrap gap-2">
        <button className="tf-button-secondary" type="button" disabled={!userId || !on || reading || pending} onClick={readBaseline}>Đọc công suất hiện tại</button>
        <button className="tf-button-primary" type="submit" disabled={pending || reading || baseline?.for !== baselineKey || actual === null || !draft}>
          {data.canRealize ? "Xác nhận công suất thực" : "Gửi đề nghị xác nhận"}
        </button>
      </div>
    </form>}
  </article>;
}
