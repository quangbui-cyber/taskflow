"use client";

import { useCallback, useEffect, useId, useState, useTransition } from "react";
import { CalendarRange, Plus, X } from "lucide-react";
import { previewTaskChainAction, previewTaskProposalAction, readTaskPlanningAction, submitTaskPlanAction } from "@/app/actions/taskPlans";
import { TASK_EXECUTION_PARTIES, taskExecutionPartyLabel, type TaskExecutionParty } from "@/lib/types";
import type { TaskPlanningView } from "@/lib/workload/planningView";
import { formatRange } from "@/lib/workload/timelineDates";
import PlanningDraftPanel from "./PlanningDraftPanel";

const roleLabels = { LEAD: "Chủ trì", SUPPORT: "Hỗ trợ", SUPERVISE: "Giám sát" } as const;
const intensityLabels = { LIGHT: "Nhẹ", MEDIUM: "Vừa", HEAVY: "Nặng" } as const;
type Person = TaskPlanningView["participants"][number];
type Estimate = { hours: number; points: number; complete: boolean } | null;
type Chain = Extract<Awaited<ReturnType<typeof previewTaskChainAction>>, { ok: true }>["value"];

function estimateLabel(estimate: Estimate) {
  if (!estimate) return "Chưa đủ dữ liệu tải";
  const format = (value: number) => value.toLocaleString("vi-VN", { maximumFractionDigits: 2 });
  return format(estimate.hours) + " giờ · " + format(estimate.points) + " điểm" + (estimate.complete ? "" : " đã tính");
}

function TaskPlanEditor({ state, reload }: { state: TaskPlanningView; reload: () => void }) {
  const [start, setStart] = useState(state.plannedStartOn ?? "");
  const [end, setEnd] = useState(state.plannedEndOn ?? "");
  const [effective, setEffective] = useState(state.today);
  const [party, setParty] = useState<TaskExecutionParty>(state.executionParty);
  const [outside, setOutside] = useState(state.externalPartyName ?? "");
  const [workType, setWorkType] = useState(state.workTypeCode ?? "");
  const [participants, setParticipants] = useState(state.participants);
  const [newPerson, setNewPerson] = useState("");
  const [step, setStep] = useState<"IDLE" | "EDIT" | "SENT">("IDLE");
  const [error, setError] = useState("");
  const [proposalEstimate, setProposalEstimate] = useState<{ before: Estimate; proposed: Estimate } | null>(null);
  const [chain, setChain] = useState<Chain | null>(null);
  const [pending, run] = useTransition();
  const fieldId = useId();
  const changed = start !== (state.plannedStartOn ?? "") || end !== (state.plannedEndOn ?? "") ||
    party !== state.executionParty || outside !== (state.externalPartyName ?? "") ||
    workType !== (state.workTypeCode ?? "") || JSON.stringify(participants) !== JSON.stringify(state.participants);

  function patch() {
    return {
      plannedStartOn: start || null, plannedEndOn: end || null,
      ...(party !== state.executionParty || outside !== (state.externalPartyName ?? "")
        ? { executionParty: party, externalPartyName: party === "COMPANY" ? null : outside.trim() || null } : {}),
      ...(workType !== (state.workTypeCode ?? "") ? { workTypeCode: workType || null } : {}),
      ...(JSON.stringify(participants) !== JSON.stringify(state.participants) ? { participants } : {}),
    };
  }

  function completeDates() {
    if ((start === "") !== (end === "") || start && end && end < start) {
      setError("Hãy nhập khoảng ngày hợp lệ.");
      return false;
    }
    if (party !== "COMPANY" && !state.assigneeId) {
      setError("Hãy chọn người phụ trách nội bộ.");
      return false;
    }
    setError("");
    return true;
  }

  function changePerson(userId: string, fields: Partial<Person>) {
    setParticipants((items) => items.map((item) => item.userId === userId ? { ...item, ...fields } : item));
    setProposalEstimate(null);
  }

  return (
    <section className="min-w-0 space-y-3" aria-labelledby={fieldId}>
      <div className="flex items-center justify-between gap-2">
        <h3 id={fieldId} className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-700">
          <CalendarRange size={14} className="text-zinc-400" aria-hidden="true" /> Kế hoạch
        </h3>
        {state.canSubmit && step !== "EDIT" && <button type="button" className="tf-button-secondary !min-h-8 !px-2"
          onClick={() => { setStep("EDIT"); setError(""); }}>Đề xuất kế hoạch</button>}
      </div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1.5 text-xs">
        <dt className="text-zinc-500">Hiện hành</dt>
        <dd className="text-right text-zinc-900" data-workload-current-plan>{formatRange(state.plannedStartOn, state.plannedEndOn)}</dd>
        <dt className="text-zinc-500">Công sức</dt>
        <dd className="text-right text-zinc-700">{estimateLabel(state.estimate)}</dd>
        {state.workTypeCode && <><dt className="text-zinc-500">Loại việc</dt><dd className="truncate text-right">{state.workTypeCode}</dd></>}
      </dl>
      {step === "EDIT" && <fieldset disabled={pending} className="min-w-0 space-y-3">
        <legend className="sr-only">Đề xuất kế hoạch</legend>
        <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
          <label className="min-w-0 text-xs font-medium text-zinc-600">Bắt đầu đề xuất
            <input type="date" value={start} className="tf-field mt-1 w-full min-w-0 !px-2"
              onChange={(event) => { setStart(event.target.value); setProposalEstimate(null); }} />
          </label>
          <label className="min-w-0 text-xs font-medium text-zinc-600">Kết thúc đề xuất
            <input type="date" min={start || undefined} value={end} className="tf-field mt-1 w-full min-w-0 !px-2"
              onChange={(event) => { setEnd(event.target.value); setProposalEstimate(null); }} />
          </label>
        </div>
        <label className="block text-xs font-medium text-zinc-600">Có hiệu lực từ
          <input type="date" min={state.today} value={effective} className="tf-field mt-1 w-full"
            onChange={(event) => { setEffective(event.target.value); setProposalEstimate(null); }} />
        </label>
        <label className="block text-xs font-medium text-zinc-600">Bên thực hiện đề xuất
          <select value={party} className="tf-field mt-1 w-full" onChange={(event) => {
            const value = event.target.value as TaskExecutionParty;
            setParty(value);
            if (value === "COMPANY") setOutside("");
            setProposalEstimate(null);
          }}>
            {TASK_EXECUTION_PARTIES.map(({ key }) => <option key={key} value={key}>{taskExecutionPartyLabel(key)}</option>)}
          </select>
        </label>
        {party !== "COMPANY" && <label className="block text-xs font-medium text-zinc-600">Tên bên ngoài
          <input value={outside} maxLength={160} className="tf-field mt-1 w-full" onChange={(event) => setOutside(event.target.value)} />
        </label>}
        <details className="space-y-3 text-xs">
          <summary className="cursor-pointer font-medium text-zinc-700">Người tham gia và định mức</summary>
          {state.workTypes.length > 0 && <label className="block font-medium text-zinc-600">Loại việc
            <select value={workType} className="tf-field mt-1 w-full" onChange={(event) => { setWorkType(event.target.value); setProposalEstimate(null); }}>
              <option value="">Theo cấu hình chương trình</option>
              {state.workTypes.map((type) => <option key={type} value={type}>{type}</option>)}
            </select>
          </label>}
          {participants.map((person) => (
            <div key={person.userId} className="min-w-0 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-medium">{state.users.find(({ id }) => id === person.userId)?.name ?? "Người tham gia"}</span>
                <button type="button" aria-label="Bỏ người tham gia" className="tf-icon-button !h-7 !min-h-7 !w-7" onClick={() => {
                  setParticipants((items) => items.filter(({ userId }) => userId !== person.userId));
                  setProposalEstimate(null);
                }}><X size={13} /></button>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <select aria-label="Vai trò" value={person.role} className="tf-field min-w-0" onChange={(event) => changePerson(person.userId, { role: event.target.value as Person["role"] })}>
                  {Object.entries(roleLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                </select>
                <select aria-label="Mức tham gia" value={person.intensity} className="tf-field min-w-0" onChange={(event) => changePerson(person.userId, { intensity: event.target.value as Person["intensity"] })}>
                  {Object.entries(intensityLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                </select>
              </div>
            </div>
          ))}
          <div className="flex items-center gap-2">
            <select aria-label="Chọn người tham gia" value={newPerson} className="tf-field min-w-0 flex-1" onChange={(event) => setNewPerson(event.target.value)}>
              <option value="">Chọn người</option>
              {state.users.filter(({ id }) => !participants.some(({ userId }) => userId === id)).map(({ id, name }) =>
                <option key={id} value={id}>{name}</option>)}
            </select>
            <button type="button" className="tf-icon-button" aria-label="Thêm người tham gia" disabled={!newPerson} onClick={() => {
              setParticipants((items) => [...items, { userId: newPerson, role: "SUPPORT", intensity: "MEDIUM",
                templateOverrideId: null, overrideReason: null, intervals: [] }]);
              setNewPerson("");
              setProposalEstimate(null);
            }}><Plus size={16} /></button>
          </div>
        </details>
        {proposalEstimate && <div role="status" className="rounded-[10px] bg-zinc-50 p-2.5 text-xs">
          <p>Hiện hành · {estimateLabel(proposalEstimate.before)}</p>
          <p>Đề xuất · {estimateLabel(proposalEstimate.proposed)}</p>
        </div>}
        {chain && <div className="space-y-1 text-xs">
          {chain.changes.map(({ taskId, before, after }) => <p key={taskId}>{formatRange(before.plannedStartOn, before.plannedEndOn)}
            {" → "}{formatRange(after.plannedStartOn, after.plannedEndOn)}</p>)}
          {chain.conflicts.map(({ code, taskId }, index) => <p className="text-amber-800" key={taskId + code + index}>
            {code === "FIXED_MILESTONE" ? "Vướng mốc cố định" : "Cần rà phụ thuộc"}
          </p>)}
        </div>}
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={!changed || !effective} className="tf-button-secondary !min-h-8" onClick={() => {
            if (!completeDates()) return;
            run(async () => {
              const id = crypto.randomUUID();
              const to = [effective, end, state.plannedEndOn ?? ""].sort().at(-1)!;
              const result = await previewTaskProposalAction({ changes: [{ id, taskId: state.taskId, effectiveOn: effective, patch: patch() }],
                selectedIds: [id], from: effective, to });
              if (!result.ok) return setError(result.message);
              setProposalEstimate(result.value.estimates[0] ?? null);
            });
          }}>Xem công sức</button>
          {start && end && <button type="button" className="tf-button-secondary !min-h-8" onClick={() => {
            if (!completeDates()) return;
            run(async () => {
              const result = await previewTaskChainAction({ rootTaskId: state.taskId, plannedStartOn: start, plannedEndOn: end, effectiveOn: effective });
              if (!result.ok) return setError(result.message);
              setChain(result.value);
            });
          }}>Xem chuỗi</button>}
          <button type="button" disabled={!changed || !effective} className="tf-button-primary !min-h-8" onClick={() => {
            if (!completeDates()) return;
            run(async () => {
              const response = await submitTaskPlanAction({ taskId: state.taskId, expectedPlanningVersion: state.version,
                effectiveOn: effective, patch: patch(), requestKey: crypto.randomUUID() });
              if (!response.ok) return setError(response.message);
              setStep("SENT");
              reload();
            });
          }}>Gửi đề xuất</button>
        </div>
      </fieldset>}
      {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
      {step === "SENT" && <p role="status" className="text-xs text-zinc-600">Đã gửi đề xuất.</p>}
      {state.proposals.length > 0 && <ul className="space-y-1 text-xs text-zinc-600">
        {state.proposals.map((row) => <li key={row.id}>
          {row.status === "PENDING" ? "Chờ duyệt" : row.revisionStatus === "APPLIED" ? "Đã áp dụng"
            : row.revisionStatus === "NEEDS_REVIEW" ? "Cần rà lại" : "Đã duyệt, chờ hiệu lực"} · {row.effectiveOn}
        </li>)}
      </ul>}
      <PlanningDraftPanel state={state} reload={reload} />
    </section>
  );
}

export default function TaskPlanFields({ taskId }: { taskId: string }) {
  const [view, setView] = useState<TaskPlanningView | null>(null);
  const [error, setError] = useState("");
  const reload = useCallback(() => {
    let active = true;
    void readTaskPlanningAction(taskId).then((response) => {
      if (!active) return;
      if (response.ok) {
        setView(response.value);
        setError("");
      } else setError(response.message);
    }).catch(() => { if (active) setError("Chưa tải được kế hoạch."); });
    return () => { active = false; };
  }, [taskId]);
  useEffect(reload, [reload]);
  if (error) return <p role="status" className="text-xs text-zinc-600">{error}</p>;
  if (!view) return <p role="status" className="text-xs text-zinc-500">Đang tải kế hoạch…</p>;
  return <TaskPlanEditor key={view.taskId + ":" + view.version} state={view} reload={reload} />;
}
