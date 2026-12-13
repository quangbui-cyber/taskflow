"use client";

import { useEffect, useState, useTransition } from "react";
import {
  cancelBalanceRequestAction, createBalanceRequestAction, readBalanceRequestsAction, resolveBalanceRequestAction,
} from "@/app/workload/actions";
import type { BalanceProject } from "@/lib/workload/balance";
import type { BalanceChangeRequests } from "@/lib/workload/balanceWeekly";
import { intensityLabels, parseParticipationRows, roleLabels, type ParticipationFormRow } from "@/lib/workload/forms";
import { endOfMonth, formatRange } from "@/lib/workload/timelineDates";
import BalanceDialog from "./BalanceDialog";
import ParticipationTimeline from "./ParticipationTimeline";

const labels = { PENDING: "Chờ xử lý", APPROVED: "Đã chấp thuận", REJECTED: "Từ chối", CANCELLED: "Đã rút", CONFLICT: "Cần rà lại" } as const;

export default function ChangeRequests({
  project, today, onClose,
}: { project: BalanceProject; today: string; onClose: () => void }) {
  const mine = project.people.filter(({ userId }) => userId === project.actorId);
  const [data, setData] = useState<BalanceChangeRequests | null>(null);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const [selectedId, setSelectedId] = useState(mine[0]?.id ?? "");
  const [effectiveOn, setEffectiveOn] = useState(today);
  const [reason, setReason] = useState("");
  const [response, setResponse] = useState<{ id: string; mode: "approve" | "reject"; why: string } | null>(null);
  const selection = mine.find(({ id }) => id === selectedId);
  const fallback: ParticipationFormRow = {
    startsOn: effectiveOn, endsOn: endOfMonth(effectiveOn || today), sizingRole: "LEAD", intensity: "MEDIUM", factor: "1", reason: "",
  };
  const preset = (person: typeof selection, on: string) => (person?.editSegments ?? []).filter(({ endsOn }) => endsOn >= on).map((row) => ({
    startsOn: row.startsOn < on ? on : row.startsOn, endsOn: row.endsOn, sizingRole: row.sizingRole,
    intensity: row.intensity, factor: String(row.adjustmentFactor), reason: row.adjustmentReason ?? "",
  }));
  const [rows, setRows] = useState<ParticipationFormRow[]>(() => preset(selection, today));
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    let active = true;
    void readBalanceRequestsAction(project.id).then((result) => {
      if (!active) return;
      if (result.ok) setData(result.value);
      else setError(result.message);
    }).catch(() => { if (active) setError("Chưa tải được yêu cầu đổi."); });
    return () => { active = false; };
  }, [project.id]);

  function act(call: () => Promise<{ ok: true } | { ok: false; message: string }>, after?: () => void) {
    setError("");
    start(async () => {
      try {
        const result = await call();
        if (result.ok) after?.();
        else setError(result.message);
        const updated = await readBalanceRequestsAction(project.id);
        if (updated.ok) setData(updated.value);
      } catch { setError("Chưa cập nhật được yêu cầu."); }
    });
  }

  function create() {
    const segments = parseParticipationRows(rows);
    if (!selection || !segments?.length || !reason.trim()) { setError("Điền khoảng phân công và nội dung đề nghị."); return; }
    act(() => createBalanceRequestAction({
      participationId: selection.id, expectedVersion: selection.version,
      effectiveOn, segments, reason, requestKey: crypto.randomUUID(),
    }), () => { setCreating(false); setReason(""); });
  }

  function decide(row: BalanceChangeRequests[number]) {
    if (!response) return;
    act(() => resolveBalanceRequestAction({
      requestId: row.id, expectedVersion: row.version, requestKey: crypto.randomUUID(),
      outcome: response.mode === "approve" ? "APPROVED" : "REJECTED", reason: response.why.trim(),
    }), () => setResponse(null));
  }

  return <BalanceDialog title="Yêu cầu đổi phân công" onClose={onClose}>
    <div className="space-y-4">
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {!data && !error && <p role="status" className="text-sm text-zinc-600">Đang tải yêu cầu…</p>}
      {!!mine.length && <button className="tf-button-secondary" type="button" onClick={() => setCreating((shown) => !shown)} aria-expanded={creating}>Tạo yêu cầu đổi</button>}
      {creating && <form onSubmit={(event) => { event.preventDefault(); create(); }}>
        <fieldset disabled={pending} className="space-y-3 rounded-[10px] border border-zinc-200 p-3">
          <label className="block text-xs text-zinc-600">Phân công
            <select className="tf-field mt-1 w-full" value={selectedId} onChange={(e) => {
              setSelectedId(e.target.value);
              setRows(preset(mine.find(({ id }) => id === e.target.value), effectiveOn));
            }}>{mine.map((person) => <option key={person.id} value={person.id}>{person.phase === "DELIVERY" ? "Triển khai" : "Đấu thầu"} · {person.requiredLevel}</option>)}</select>
          </label>
          <label className="block text-xs text-zinc-600">Ngày hiệu lực
            <input className="tf-field mt-1 w-full min-w-0" type="date" value={effectiveOn} required min={today} onChange={(e) => {
              setEffectiveOn(e.target.value);
              setRows(preset(selection, e.target.value));
            }} />
          </label>
          <ParticipationTimeline legend="Phân công đề nghị" rows={rows} onChange={setRows} emptyRow={fallback} />
          <label className="block text-xs text-zinc-600">Nội dung đề nghị
            <textarea className="tf-field mt-1 w-full" required rows={2} maxLength={2_000} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <button type="submit" className="tf-button-primary">Gửi yêu cầu đổi</button>
        </fieldset>
      </form>}
      {data?.length === 0 && <p className="text-sm text-zinc-600">Chưa có yêu cầu đổi.</p>}
      {data?.map((row) => <article key={row.id} className="space-y-3 rounded-[10px] border border-zinc-200 p-3">
        <div>
          <h4 className="break-words text-sm font-semibold">{row.by} · {labels[row.status]}</h4>
          <p className="text-xs text-zinc-600">{row.phase === "DELIVERY" ? "Triển khai" : "Đấu thầu"} · {row.level} · từ {formatRange(row.on, row.on)}</p>
        </div>
        {row.reason && <p className="break-words text-sm text-zinc-700">{row.reason}</p>}
        <ul className="space-y-1 text-xs text-zinc-700">{row.proposed.map(({ startsOn, endsOn, sizingRole, intensity }) => <li key={startsOn}>
          {formatRange(startsOn, endsOn)} · {roleLabels[sizingRole]} · {intensityLabels[intensity]}
        </li>)}</ul>
        <div className="flex flex-wrap gap-2">
          {row.canApprove && <button type="button" className="tf-button-secondary" disabled={pending} onClick={() => setResponse({ id: row.id, mode: "approve", why: "" })}>Chấp thuận</button>}
          {row.canReject && <button type="button" className="tf-button-secondary" disabled={pending} onClick={() => setResponse({ id: row.id, mode: "reject", why: "" })}>Từ chối</button>}
          {row.canCancel && <button type="button" className="tf-button-secondary" disabled={pending} onClick={() => act(() => cancelBalanceRequestAction({
            requestId: row.id, expectedVersion: row.version, requestKey: crypto.randomUUID(),
          }))}>Rút yêu cầu</button>}
        </div>
        {response?.id === row.id && <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); decide(row); }}>
          <label className="block text-xs text-zinc-600">{response.mode === "approve" ? "Ghi chú chấp thuận" : "Lý do từ chối"}
            <textarea className="tf-field mt-1 w-full" rows={2} required={response.mode === "reject"} maxLength={2_000} value={response.why}
              onChange={(e) => setResponse({ ...response, why: e.target.value })} />
          </label>
          <button className="tf-button-primary" type="submit" disabled={pending}>{response.mode === "approve" ? "Áp phân công đề nghị" : "Xác nhận từ chối"}</button>
        </form>}
      </article>)}
    </div>
  </BalanceDialog>;
}
