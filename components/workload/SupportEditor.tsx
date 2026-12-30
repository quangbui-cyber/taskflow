"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { applyBalanceSupportAction, previewBalanceSupportAction } from "@/app/workload/actions";
import type { BalanceData, BalanceProject } from "@/lib/workload/balance";
import { balanceJobLevel, parseParticipationRows, type ParticipationFormRow } from "@/lib/workload/forms";
import type { SupportDecisionInput } from "@/lib/workload/supportDecisions";
import type { WorkloadResponsibilityKind } from "@/lib/workload/types";
import { WORKLOAD_JOB_LEVELS } from "@/lib/workload/types";
import { responsibilityLabels } from "@/lib/workload/forms";
import BalanceDialog from "./BalanceDialog";
import ParticipationTimeline from "./ParticipationTimeline";
import TaskHandoverPicker from "./TaskHandoverPicker";
import type { HandoverChoices } from "@/lib/workload/balanceWeekly";

type Person = BalanceProject["people"][number];
type Preview = Extract<Awaited<ReturnType<typeof previewBalanceSupportAction>>, { ok: true }>["value"];
const selector = "tf-field mt-1 w-full min-w-0";

function editableRows(person: Person | undefined, on: string, fallback: ParticipationFormRow) {
  const rows = (person?.editSegments ?? []).filter(({ endsOn }) => endsOn >= on).map((row) => ({
    startsOn: row.startsOn < on ? on : row.startsOn, endsOn: row.endsOn,
    sizingRole: row.sizingRole, intensity: row.intensity,
    factor: String(row.adjustmentFactor), reason: row.adjustmentReason ?? "",
  }));
  return rows.length ? rows : [fallback];
}

function pointLabel(row: Preview["before"][number]["periods"][number] | undefined) {
  if (!row) return "Thiếu dữ liệu";
  const layers = row.load.filter(({ layer }) => layer !== "FORECAST");
  const sum = layers.reduce((total, layer) => total + layer.knownPoints, 0);
  const formatted = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 2 }).format(sum);
  if (layers.some(({ completePoints }) => completePoints === null)) return formatted + " điểm đã có · thiếu dữ liệu";
  return formatted + " điểm";
}

export default function SupportEditor({
  project, data, onClose,
}: { project: BalanceProject; data: BalanceData; onClose: () => void }) {
  const router = useRouter();
  const firstDay = data.from > data.asOf ? data.from : data.asOf;
  const leadOptions = project.people.filter(({ editSegments }) => editSegments.some(({ sizingRole }) => sizingRole === "LEAD"));
  const [leadId, setLeadId] = useState(leadOptions[0]?.id ?? "");
  const [helperId, setHelperId] = useState("");
  const [handovers, setHandovers] = useState<HandoverChoices>([]);
  const [level, setLevel] = useState<string>("AE");
  const [scopeId, setScopeId] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [retainKind, setRetainKind] = useState<WorkloadResponsibilityKind>("EXECUTE");
  const [supportKind, setSupportKind] = useState<WorkloadResponsibilityKind>("EXECUTE");
  const [effectiveOn, setEffectiveOn] = useState(firstDay);
  const [reason, setReason] = useState("");
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<{ input: SupportDecisionInput; data: Preview } | null>(null);
  const requestKey = useRef<string | null>(null);
  const lead = leadOptions.find(({ id }) => id === leadId);
  const helper = project.people.find(({ phase, userId }) => phase === lead?.phase && userId === helperId);
  const scope = project.scopes.find(({ id }) => id === scopeId);

  const fallback = (role: "LEAD" | "SUPPORT", on = effectiveOn): ParticipationFormRow => ({
    startsOn: on, endsOn: data.to >= on ? data.to : on, sizingRole: role, intensity: "MEDIUM", factor: "1", reason: "",
  });
  const [leadRows, setLeadRows] = useState(() => editableRows(lead, firstDay, fallback("LEAD", firstDay)));
  const [helperRows, setHelperRows] = useState(() => editableRows(helper, firstDay, fallback("SUPPORT", firstDay)));

  function markChanged() {
    setPreview(null);
    setError("");
    requestKey.current = null;
  }

  function submitPreview() {
    setPreview(null);
    setError("");
    const kept = parseParticipationRows(leadRows);
    const added = parseParticipationRows(helperRows);
    const requiredLevel = balanceJobLevel(level);
    const title = scope?.title ?? newTitle.trim();
    if (!lead || !helperId || !kept?.length || !added?.length || !title || !reason.trim() || !requiredLevel) {
      setError("Chọn người, mảng việc và khoảng ngày hợp lệ.");
      return;
    }
    const responsibilities = (["RETAINED", "SUPPORT"] as const).flatMap((allocation) => {
      const person = allocation === "RETAINED" ? lead : helper;
      const current = (scope?.editResponsibilities ?? []).filter((row) => row.participationId === person?.id && row.endsOn >= effectiveOn);
      if (current.length) return current.map((row) => ({
        allocation, kind: row.kind, description: row.description,
        startsOn: row.startsOn < effectiveOn ? effectiveOn : row.startsOn, endsOn: row.endsOn,
      }));
      const proposed = allocation === "RETAINED" ? kept : added;
      const kind = allocation === "RETAINED" ? retainKind : supportKind;
      return proposed.map(({ startsOn, endsOn }) => ({ allocation, kind, startsOn, endsOn, description: null }));
    });
    const input: SupportDecisionInput = {
      programId: project.id, expectedProgramVersion: project.version, requestKey: requestKey.current ??= crypto.randomUUID(),
      effectiveOn, reason, retained: { participationId: lead.id, expectedVersion: lead.version, segments: kept },
      support: helper
        ? { participationId: helper.id, expectedVersion: helper.version, segments: added }
        : { participationId: null, expectedVersion: 0, phase: lead.phase, requiredLevel, assignee: { kind: "PERSON", userId: helperId }, segments: added },
      scopes: [{ scopeId: scope?.id ?? null, expectedVersion: scope?.version ?? 0, title, responsibilities }], handovers: handovers.map(({ id, planningVersion, updatedAt }) => ({ id, planningVersion, updatedAt })),
    };
    start(async () => {
      try {
        const result = await previewBalanceSupportAction(input, data.from.slice(0, 7));
        if (result.ok) setPreview({ input, data: result.value });
        else setError(result.message);
      } catch { setError("Chưa xem trước được thay đổi."); }
    });
  }

  function apply() {
    if (!preview) return;
    setError("");
    start(async () => {
      try {
        const result = await applyBalanceSupportAction(preview.input, data.from.slice(0, 7));
        if (result.ok) {
          if (result.value.handovers.some(({ status }) => status === "NOT_SCHEDULABLE")) {
            setError("Đã lưu phân công. Có việc chưa lên lịch bàn giao, xem kết quả ở Rà soát tuần.");
            setPreview(null);
          } else onClose();
          router.refresh();
        } else {
          setError(result.message);
          setPreview(null);
          if (result.code === "STALE") router.refresh();
        }
      } catch { setError("Chưa lưu được phân công."); }
    });
  }

  return (
    <BalanceDialog title="Phân công hỗ trợ" onClose={onClose}>
      <form className="space-y-4" onChange={markChanged} onSubmit={(e) => { e.preventDefault(); submitPreview(); }}>
        <fieldset disabled={pending} className="min-w-0 space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="min-w-0 text-xs text-zinc-600">Người chạy chính
              <select className={selector} required value={leadId} onChange={(e) => {
                const id = e.target.value;
                setLeadId(id);
                setLeadRows(editableRows(leadOptions.find((row) => row.id === id), effectiveOn, fallback("LEAD")));
                setHelperId("");
                setHandovers([]);
                setHelperRows([fallback("SUPPORT")]);
              }}><option value="">Chọn người chạy chính</option>{leadOptions.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.phase === "DELIVERY" ? "Triển khai" : "Đấu thầu"}</option>)}</select>
            </label>
            <label className="min-w-0 text-xs text-zinc-600">Người hỗ trợ
              <select className={selector} required value={helperId} onChange={(e) => {
                const id = e.target.value;
                setHelperId(id);
                setHelperRows(editableRows(project.people.find((p) => p.userId === id && p.phase === lead?.phase), effectiveOn, fallback("SUPPORT")));
              }}><option value="">Chọn người hỗ trợ</option>{data.assignable.filter(({ id }) => id !== lead?.userId).map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</select>
            </label>
            {!helper && <label className="min-w-0 text-xs text-zinc-600">Cấp cho mảng hỗ trợ
              <select className={selector} value={level} onChange={(e) => setLevel(e.target.value)}>{WORKLOAD_JOB_LEVELS.map((item) => <option key={item}>{item}</option>)}</select>
            </label>}
            <label className="min-w-0 text-xs text-zinc-600">Ngày hiệu lực
              <input className={selector} required type="date" min={firstDay} max={data.to} value={effectiveOn} onChange={(e) => {
                const on = e.target.value;
                setEffectiveOn(on);
                setLeadRows(editableRows(lead, on, fallback("LEAD", on)));
                setHelperRows(editableRows(helper, on, fallback("SUPPORT", on)));
              }} />
            </label>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="min-w-0 text-xs text-zinc-600">Mảng việc
              <select className={selector} value={scopeId} onChange={(e) => { setScopeId(e.target.value); setHandovers([]); }}><option value="">Mảng mới</option>{project.scopes.map(({ id, title }) => <option key={id} value={id}>{title}</option>)}</select>
            </label>
            {!scope && <label className="min-w-0 text-xs text-zinc-600">Tên mảng mới<input className={selector} maxLength={240} required value={newTitle} onChange={(e) => setNewTitle(e.target.value)} /></label>}
            {(!scope || !scope.editResponsibilities.some((r) => r.participationId === lead?.id && r.endsOn >= effectiveOn)) && (
              <label className="min-w-0 text-xs text-zinc-600">Phần giữ lại
                <select className={selector} value={retainKind} onChange={(e) => setRetainKind(e.target.value as WorkloadResponsibilityKind)}>{Object.entries(responsibilityLabels).map(([key, text]) => <option key={key} value={key}>{text}</option>)}</select>
              </label>
            )}
            {(!scope || !scope.editResponsibilities.some((r) => r.participationId === helper?.id && r.endsOn >= effectiveOn)) && (
              <label className="min-w-0 text-xs text-zinc-600">Phần hỗ trợ
                <select className={selector} value={supportKind} onChange={(e) => setSupportKind(e.target.value as WorkloadResponsibilityKind)}>{Object.entries(responsibilityLabels).map(([key, text]) => <option key={key} value={key}>{text}</option>)}</select>
              </label>
            )}
          </div>
          <ParticipationTimeline legend="Lịch người chạy chính" rows={leadRows} onChange={(rows) => { markChanged(); setLeadRows(rows); }} emptyRow={fallback("LEAD")} />
          <ParticipationTimeline legend="Lịch người hỗ trợ" rows={helperRows} onChange={(rows) => { markChanged(); setHelperRows(rows); }} emptyRow={fallback("SUPPORT")} />
          {scope && helperId && <TaskHandoverPicker programId={project.id} scopeId={scope.id}
            key={scope.id} recipient={data.assignable.find(({ id }) => id === helperId)?.name ?? "Người hỗ trợ"}
            on={effectiveOn} selection={handovers} onChange={(selection) => { markChanged(); setHandovers(selection); }} />}
          <label className="block text-xs text-zinc-600">Lý do phân công
            <textarea className={selector} required maxLength={2_000} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
        </fieldset>
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        {preview && <div aria-live="polite" className="space-y-2 rounded-[10px] bg-zinc-50 p-3">
          <h4 className="text-sm font-semibold">Tải toàn công ty · {data.from.slice(0, 7)}</h4>
          {preview.data.after.map((row) => <p key={row.userId} className="break-words text-sm text-zinc-700">
            {data.assignable.find(({ id }) => id === row.userId)?.name ?? project.people.find(({ userId }) => userId === row.userId)?.name ?? "Nhân sự"} · {pointLabel(preview.data.before.find(({ userId }) => userId === row.userId)?.periods[0])} → {pointLabel(row.periods[0])}
          </p>)}
        </div>}
        <div className="flex flex-wrap justify-end gap-2">
          <button className="tf-button-secondary" type="submit" disabled={pending}>Xem trước phân công</button>
          {preview && <button className="tf-button-primary" type="button" disabled={pending} onClick={apply}>Lưu phân công</button>}
        </div>
      </form>
    </BalanceDialog>
  );
}
