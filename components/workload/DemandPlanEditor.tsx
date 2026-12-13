"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { mutateDemandPlanAction, readDemandPlanAction } from "@/app/workload/actions";
import { WORKLOAD_JOB_LEVELS, type WorkloadJobLevel, type WorkloadPhase } from "@/lib/workload/types";
import BalanceDialog from "./BalanceDialog";
import { Field, NumberInput, field, valueLabel } from "./SettingsFields";

type Data = Extract<Awaited<ReturnType<typeof readDemandPlanAction>>, { ok: true }>["value"];
type Key = Data["key"];

export default function DemandPlanEditor({ initial, team, month, onClose }: {
  initial?: Key; team: string; month: string; onClose: () => void;
}) {
  const router = useRouter();
  const [key, setKey] = useState<Key>(initial ?? { teamId: team, month, programTypeCode: "", tier: "", phase: "DELIVERY" });
  const [data, setData] = useState<Data | null>(null);
  const [goal, setGoal] = useState<number | null>(null);
  const [level, setLevel] = useState<WorkloadJobLevel>("AE");
  const [override, setOverride] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [pending, start] = useTransition();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function load(selected: Key, adoptingGoal = false) {
    const updated = await readDemandPlanAction(selected);
    if (!updated.ok) { setError(updated.message); return; }
    setData(updated.value);
    if (adoptingGoal) setGoal(updated.value.goalCount);
  }
  function keyChange(patch: Partial<Key>) { setKey({ ...key, ...patch }); setData(null); setGoal(null); setMessage(""); }
  function run(command: Parameters<typeof mutateDemandPlanAction>[0], success: string) {
    setError("");
    setMessage("");
    start(async () => {
      try {
        const result = await mutateDemandPlanAction(command);
        if (result.ok) { setMessage(success); router.refresh(); }
        else setError(result.message);
        await load(key);
      } catch { setError("Chưa cập nhật được kế hoạch."); }
    });
  }
  function lookup() {
    setError("");
    start(async () => {
      try { await load(key, true); } catch { setError("Chưa tải được kế hoạch."); }
    });
  }
  return <BalanceDialog title="Khối lượng kế hoạch tháng" onClose={onClose}>
    <div className="space-y-4">
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); lookup(); }}>
        <fieldset disabled={pending} className="grid gap-2 sm:grid-cols-2">
          <Field label="Tháng có việc"><input type="month" required className={field} value={key.month} onChange={(e) => keyChange({ month: e.target.value })} /></Field>
          <Field label="Loại dự án"><input className={field} required placeholder="EVENT" value={key.programTypeCode} onChange={(e) => keyChange({ programTypeCode: e.target.value })} /></Field>
          <Field label="Hạng kế hoạch"><input className={field} required value={key.tier} onChange={(e) => keyChange({ tier: e.target.value })} /></Field>
          <Field label="Giai đoạn"><select className={field} value={key.phase} onChange={(e) => keyChange({ phase: e.target.value as WorkloadPhase })}>
            <option value="DELIVERY">Triển khai</option><option value="BIDDING">Đấu thầu</option>
          </select></Field>
          <button type="submit" className="tf-button-secondary justify-self-start">Xem kế hoạch</button>
        </fieldset>
      </form>
      {error && <p className="text-sm text-red-700" role="alert">{error}</p>}
      {message && <p className="text-sm text-emerald-700" role="status">{message}</p>}
      {data && <>
        {data.canManage && <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => {
          e.preventDefault();
          if (goal === null) return;
          run({ kind: "save", input: { ...key, goalCount: goal, expectedVersion: data.row?.version ?? 0, requestKey: crypto.randomUUID() } }, "Đã lưu kế hoạch.");
        }}>
          <Field label="Tổng mục tiêu"><NumberInput integer value={goal} onChange={setGoal} /></Field>
          <button className="tf-button-primary" type="submit" disabled={pending || goal === null}>Lưu mục tiêu</button>
        </form>}
        <p className="text-sm text-zinc-700">Tổng {data.goalCount} · Đã xác nhận {data.confirmed} · Chưa có nguồn {data.remaining}</p>
        {data.suggestions.length > 0 && <div className="space-y-2">
          <h4 className="text-sm font-semibold">Nguồn chờ đối chiếu</h4>
          {data.suggestions.map((row, i) => <div className="flex flex-wrap items-center justify-between gap-2 text-sm" key={row.programId}>
            <span className="break-words">{data.sourceNames[row.programId] ?? `Nguồn ${i + 1}`} · {row.layer === "CONFIRMED" ? "Triển khai" : row.layer === "BIDDING" ? "Đấu thầu" : "Dự kiến"}</span>
            {data.canManage && data.row && <button type="button" className="tf-button-secondary" disabled={pending} onClick={() => {
              if (!data.row) return;
              run({ kind: "confirm", input: { rowId: data.row.id, programId: row.programId, expectedVersion: data.row.version, requestKey: crypto.randomUUID() } }, "Đã xác nhận nguồn.");
            }}>Xác nhận nguồn</button>}
          </div>)}
        </div>}
        {!!data.matches.length && <ul className="space-y-1 text-sm text-zinc-700" aria-label="Nguồn đã xác nhận">
          {data.matches.map((row, i) => <li className="break-words" key={row.id}>{data.sourceNames[row.programId] ?? `Nguồn ${i + 1}`}</li>)}
        </ul>}
        {data.canManage && data.row && <form className="space-y-2 rounded-[10px] border border-zinc-200 p-3" onSubmit={(e) => {
          e.preventDefault();
          if (!data.row) return;
          run({ kind: "override", input: { rowId: data.row.id, level, points: override, reason, expectedVersion: data.row.version, requestKey: crypto.randomUUID() } }, "Đã lưu điều chỉnh.");
        }}>
          <h4 className="text-sm font-semibold">Điều chỉnh nhu cầu tháng</h4>
          <div className="grid gap-2 sm:grid-cols-2">
            <Field label="Cấp điều chỉnh"><select className={field} value={level} onChange={(e) => setLevel(e.target.value as WorkloadJobLevel)}>{WORKLOAD_JOB_LEVELS.map((row) => <option key={row}>{row}</option>)}</select></Field>
            <Field label="Điểm điều chỉnh"><NumberInput value={override} onChange={setOverride} /></Field>
          </div>
          <Field label="Lý do điều chỉnh"><input className={field} required maxLength={160} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          <p className="text-xs text-zinc-600">Mẫu theo cấp · {valueLabel(data.levels.find((row) => row.level === level)?.baseline)}</p>
          <button className="tf-button-secondary" type="submit" disabled={pending}>Lưu điều chỉnh</button>
        </form>}
      </>}
    </div>
  </BalanceDialog>;
}
