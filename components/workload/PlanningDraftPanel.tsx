"use client";

import { useState, useTransition } from "react";
import { addPlanningProposalAction, applyPlanningDraftAction, applyTaskAccountingAction, createPlanningDraftAction,
  previewPlanningDraftAction, previewTaskAccountingAction } from "@/app/actions/taskPlans";
import type { TaskPlanningView } from "@/lib/workload/planningView";

type Preview = Extract<Awaited<ReturnType<typeof previewPlanningDraftAction>>, { ok: true }>["value"];
type Switch = Extract<Awaited<ReturnType<typeof previewTaskAccountingAction>>, { ok: true }>["value"];
type AccountingRequest = Parameters<typeof previewTaskAccountingAction>[0];

const choices: Record<string, string> = {
  PLAN: "Lịch và phân công", DEPENDENCY: "Phụ thuộc", EXECUTION_PARTY: "Bên thực hiện",
  STALE: "Dữ liệu đã đổi", FORBIDDEN: "Thiếu quyền nguồn", FIXED_MILESTONE: "Vướng mốc cố định",
  DEPENDENCY_CHANGED: "Phụ thuộc đã đổi", DEPENDENCY_REQUIRED: "Cần rà phụ thuộc",
  DEPENDENCY_GROUP_BLOCKED: "Cần rà thay đổi liên quan", PERIOD_LOCKED: "Kỳ đã khóa", COMMITMENT: "Vượt hạn cam kết",
  APPLIED: "Đã áp dụng", APPROVED_FUTURE: "Đã duyệt, chờ hiệu lực", NEEDS_REVIEW: "Cần rà lại",
};
const valueText = (code: string) => choices[code] ?? "Cần rà lại";

function AccountingControls({ state, reload }: { state: TaskPlanningView; reload: () => void }) {
  const [effectiveOn, setEffectiveOn] = useState(state.today);
  const [confirmation, setConfirmation] = useState<{ request: AccountingRequest; result: Switch } | null>(null);
  const [message, setMessage] = useState("");
  const [pending, run] = useTransition();
  if (!state.accounting) return null;
  const { accounting } = state;
  const target = accounting.source === "TOTAL" ? "TASK" : "TOTAL";
  function inspect() {
    const request = { programId: accounting.programId, participationId: accounting.participationId,
      expectedParticipationVersion: accounting.participationVersion, expectedProgramVersion: accounting.programVersion,
      effectiveOn, target, requestKey: crypto.randomUUID() } as const;
    setMessage("");
    run(async () => {
      const result = await previewTaskAccountingAction(request);
      if (!result.ok) {
        setConfirmation(null);
        setMessage(result.message);
        return;
      }
      setConfirmation({ request, result: result.value });
    });
  }
  return (
    <details className="space-y-3 border-t border-zinc-200 pt-3">
      <summary className="cursor-pointer text-xs font-medium text-zinc-700">
        Nguồn tính hiện tại · {accounting.source === "TOTAL" ? "Mức tổng" : "Theo việc"}
      </summary>
      <label className="block text-xs font-medium text-zinc-500">
        Ngày đổi nguồn
        <input type="date" min={state.today} value={effectiveOn} className="tf-field mt-1 w-full"
          onChange={(event) => { setEffectiveOn(event.target.value); setConfirmation(null); }} />
      </label>
      <button type="button" className="tf-button-secondary" disabled={pending || !effectiveOn} onClick={inspect}>
        Xem trước {target === "TASK" ? "Theo việc" : "Mức tổng"}
      </button>
      {confirmation && <div className="space-y-2 text-xs">
        <p>Độ phủ {confirmation.result.coverage.numerator}/{confirmation.result.coverage.denominator}</p>
        {confirmation.result.canApply && <button type="button" className="tf-button-primary" disabled={pending} onClick={() =>
          run(async () => {
            const result = await applyTaskAccountingAction({ ...confirmation.request, previewToken: confirmation.result.hash });
            setMessage(result.ok ? "Đã xác nhận ngày đổi nguồn." : result.message);
            setConfirmation(null);
            if (result.ok) reload();
          })}>Xác nhận đổi nguồn</button>}
      </div>}
      {message && <p role="status" className="text-xs text-zinc-600">{message}</p>}
    </details>
  );
}

export default function PlanningDraftPanel({ state, reload }: { state: TaskPlanningView; reload: () => void }) {
  const [selection, setSelection] = useState<string[]>([]);
  const [preview, setPreview] = useState<{ value: Preview; draftId: string; version: number; selectedIds: string[] } | null>(null);
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState("");
  const [pending, run] = useTransition();
  const draft = state.drafts[0];
  const pendingRows = draft?.changes.filter(({ status }) => status === "PENDING") ?? [];
  const selectionIds = selection.filter((id) => pendingRows.some((row) => row.id === id));
  const attachedIds = new Set(state.drafts.flatMap(({ changes }) => changes.map(({ originProposalId }) => originProposalId)));

  function attach(proposalId: string) {
    setError("");
    setPreview(null);
    run(async () => {
      const created = draft ? null : await createPlanningDraftAction({ requestKey: crypto.randomUUID() });
      if (created && !created.ok) return setError(created.message);
      const current = draft ?? created?.value;
      if (!current) return;
      const result = await addPlanningProposalAction({ draftId: current.id, expectedDraftVersion: current.version,
        proposalId, requestKey: crypto.randomUUID() });
      if (!result.ok) return setError(result.message);
      setSelection((before) => [...before, result.value.id]);
      reload();
    });
  }

  if (!state.canManage) return null;
  return (
    <section className="min-w-0 space-y-3 border-t border-zinc-200 pt-3" aria-label="Nháp kế hoạch">
      {state.proposals.some(({ canApprove, id }) => canApprove && !attachedIds.has(id)) &&
        <ul className="space-y-2">
          {state.proposals.filter(({ canApprove, id }) => canApprove && !attachedIds.has(id)).map((proposal) =>
            <li key={proposal.id} className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span>Đề xuất từ {proposal.effectiveOn}</span>
              <button type="button" className="tf-button-secondary !min-h-8" disabled={pending} onClick={() => attach(proposal.id)}>
                Thêm vào nháp
              </button>
            </li>)}
        </ul>}
      {draft && <div className="space-y-2">
        <h4 className="text-xs font-semibold text-zinc-800">Nháp kế hoạch</h4>
        {draft.changes.map((row) => (
          <label key={row.id} className="flex items-center gap-2 text-xs text-zinc-700">
            <input type="checkbox" checked={selectionIds.includes(row.id)} disabled={pending || row.status !== "PENDING"}
              onChange={(event) => {
                setPreview(null);
                setSelection((items) => event.target.checked ? [...items, row.id] : items.filter((id) => id !== row.id));
              }} />
            {valueText(row.kind)} · {row.effectiveOn} {row.status !== "PENDING" ? "· " + valueText(row.status) : ""}
          </label>
        ))}
        <button type="button" className="tf-button-secondary !min-h-8" disabled={pending || !selectionIds.length} onClick={() => {
          setError("");
          run(async () => {
            const result = await previewPlanningDraftAction({ draftId: draft.id, expectedDraftVersion: draft.version, selectedChangeIds: selectionIds });
            if (!result.ok) return setError(result.message);
            setPreview({ value: result.value, draftId: draft.id, version: draft.version, selectedIds: selectionIds });
          });
        }}>Xem trước phần đã chọn</button>
      </div>}
      {preview && <div className="min-w-0 space-y-2 rounded-[10px] bg-zinc-50 p-3 text-xs" aria-label="So sánh tải theo đề xuất">
        {[...preview.value.conflicts, ...preview.value.rejected, ...preview.value.warnings].map(({ changeId, code }, index) =>
          <p className="text-amber-800" key={changeId + code + index}>{valueText(code)}</p>)}
        {preview.value.comparison.map(({ userId, before, proposed }) => {
          const name = state.users.find(({ id }) => id === userId)?.name;
          if (!name) return null;
          const points = (rows: typeof before) => rows.flatMap(({ load }) => load.filter(({ layer }) => layer !== "FORECAST"))
            .reduce((sum, row) => sum + row.knownPoints, 0);
          return <p key={userId} className="break-words">{name} · {points(before).toLocaleString("vi-VN", { maximumFractionDigits: 2 })}
            {" → "}{points(proposed).toLocaleString("vi-VN", { maximumFractionDigits: 2 })} điểm đã tính</p>;
        })}
        <button type="button" className="tf-button-primary !min-h-8" disabled={pending} onClick={() => {
          setError("");
          run(async () => {
            const result = await applyPlanningDraftAction({ draftId: preview.draftId,
              expectedDraftVersion: preview.version, selectedChangeIds: preview.selectedIds,
              previewToken: preview.value.hash, requestKey: crypto.randomUUID() });
            setPreview(null);
            if (!result.ok) return setError(result.message);
            setReceipt([...new Set(result.value.outcomes.map(({ code }) => valueText(code)))].join(" · "));
            reload();
          });
        }}>Xác nhận phần đã chọn</button>
      </div>}
      {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
      {receipt && <p role="status" className="text-xs text-zinc-600">{receipt}</p>}
      <AccountingControls state={state} reload={reload} />
    </section>
  );
}
