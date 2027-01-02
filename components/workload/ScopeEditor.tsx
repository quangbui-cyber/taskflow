"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { linkBalanceScopeTasksAction, listBalanceScopeTasksAction, saveBalanceScopeAction } from "@/app/workload/actions";
import type { BalanceProject } from "@/lib/workload/balance";
import BalanceDialog from "./BalanceDialog";

export default function ScopeEditor({ project, onClose }: { project: BalanceProject; onClose: () => void }) {
  const router = useRouter();
  const [scopeId, setScopeId] = useState("");
  const [title, setTitle] = useState("");
  const [choices, setChoices] = useState<{ id: string; title: string }[] | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  const current = project.scopes.find(({ id }) => id === scopeId);
  const context = { programId: project.id, expectedProgramVersion: project.version };

  function save() {
    setError("");
    start(async () => {
      try {
        const result = await saveBalanceScopeAction({ ...context, scopeId: current?.id ?? null,
          expectedVersion: current?.version ?? 0, title, requestKey: crypto.randomUUID() });
        if (result.ok) { onClose(); router.refresh(); }
        else { setError(result.message); if (result.code === "STALE") router.refresh(); }
      } catch { setError("Chưa lưu được mảng việc."); }
    });
  }

  function loadTasks() {
    setError("");
    start(async () => {
      try {
        const result = await listBalanceScopeTasksAction(project.id);
        if (result.ok) setChoices(result.value);
        else setError(result.message);
      } catch { setError("Chưa tải được danh sách việc."); }
    });
  }

  function linkTasks() {
    if (!current || !selected.length) return;
    setError("");
    start(async () => {
      try {
        const result = await linkBalanceScopeTasksAction({ ...context, scopeId: current.id, expectedVersion: current.version,
          taskIds: selected, requestKey: crypto.randomUUID() });
        if (result.ok) { onClose(); router.refresh(); }
        else { setError(result.message); if (result.code === "STALE") router.refresh(); }
      } catch { setError("Chưa liên kết được các việc đã chọn."); }
    });
  }

  return (
    <BalanceDialog title="Mảng việc" onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <fieldset className="space-y-3" disabled={pending}>
          <label className="block text-xs text-zinc-600">Mảng
            <select className="tf-field mt-1 w-full" value={scopeId} onChange={(e) => {
              const id = e.target.value;
              setScopeId(id);
              setTitle(project.scopes.find((row) => row.id === id)?.title ?? "");
              setSelected([]);
              setError("");
            }}><option value="">Mảng mới</option>{project.scopes.map((scope) => <option key={scope.id} value={scope.id}>{scope.title}</option>)}</select>
          </label>
          <label className="block text-xs text-zinc-600">Tên mảng
            <input className="tf-field mt-1 w-full" required maxLength={240} value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          {current && project.href && (choices === null
            ? <button type="button" className="tf-button-secondary" onClick={loadTasks}>Chọn việc để liên kết</button>
            : <fieldset className="space-y-2 rounded-[10px] border border-zinc-200 p-3">
              <legend className="px-1 text-xs font-semibold">Việc trong dự án</legend>
              {choices.length === 0 && <p className="text-sm text-zinc-500">Chưa có việc để liên kết.</p>}
              <div className="max-h-56 overflow-y-auto">
                {choices.map(({ id, title: label }) => <label key={id} className="flex items-start gap-2 py-1.5 text-sm text-zinc-800">
                  <input type="checkbox" className="mt-1" checked={selected.includes(id)} onChange={(e) => setSelected(e.target.checked ? [...selected, id] : selected.filter((row) => row !== id))} />
                  <span className="min-w-0 break-words">{label}</span>
                </label>)}
              </div>
              <button type="button" className="tf-button-secondary" disabled={!selected.length} onClick={linkTasks}>Liên kết việc đã chọn</button>
            </fieldset>)}
        </fieldset>
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <div className="flex justify-end"><button type="submit" disabled={pending} className="tf-button-primary">Lưu mảng</button></div>
      </form>
    </BalanceDialog>
  );
}
