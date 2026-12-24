"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { addBalanceSignalAction, appendWeeklyReviewAction, readWeeklyReviewAction } from "@/app/workload/actions";
import type { WeeklyReviewData } from "@/lib/workload/balanceWeekly";
import type { BalanceProject } from "@/lib/workload/balance";
import { formatDayMonth } from "@/lib/workload/timelineDates";
import BalanceDialog from "./BalanceDialog";

const names = { NOTE: "Ghi chú", UNCHANGED: "Đã rà — giữ nguyên", CLOSE: "Đóng theo dõi" } as const;
const handoverLabels: Record<string, string> = {
  PLANNED: "Đã lên lịch", APPLIED: "Đã bàn giao", NEEDS_REVIEW: "Cần rà lại",
  CANCELLED: "Đã hủy", NOT_SCHEDULABLE: "Chưa lên lịch được",
};
const number = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 2 });
const time = new Intl.DateTimeFormat("vi-VN", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Ho_Chi_Minh" });

type PersonLoad = { userId: string; name: string; points: number | null; complete: boolean };
type Snapshot = { month: string; people: PersonLoad[] };
function describe(row: PersonLoad | undefined) {
  if (row?.points == null) return "Thiếu dữ liệu";
  return number.format(row.points) + " điểm" + (row.complete ? "" : " đã có · thiếu dữ liệu");
}

function Comparison({ value }: { value: WeeklyReviewData["rows"][number]["comparison"] }) {
  const before = value?.before as Snapshot | undefined;
  const after = value?.after as Snapshot | undefined;
  if (!before || !after) return null;
  return <div className="rounded-[10px] bg-zinc-50 p-3 text-sm text-zinc-700">
    <p className="mb-1 font-medium">Tải toàn công ty · {after.month}</p>
    <ul>{after.people.map((row) => <li className="break-words" key={row.userId}>
      {row.name} · {describe(before.people.find(({ userId }) => userId === row.userId))} → {describe(row)}
    </li>)}</ul>
  </div>;
}

export default function WeeklyReview({
  project, onClose, onAdjust,
}: { project: BalanceProject; onClose: () => void; onAdjust: () => void }) {
  const router = useRouter();
  const [data, setData] = useState<WeeklyReviewData | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState<Record<string, string>>({});
  const [signal, setSignal] = useState("");
  const [pending, start] = useTransition();

  useEffect(() => {
    let active = true;
    void readWeeklyReviewAction(project.id).then((result) => {
      if (!active) return;
      if (result.ok) setData(result.value);
      else setError(result.message);
    }).catch(() => { if (active) setError("Chưa tải được buổi rà soát."); });
    return () => { active = false; };
  }, [project.id]);

  function append(row: WeeklyReviewData["rows"][number], kind: keyof typeof names) {
    setError("");
    start(async () => {
      try {
        const result = await appendWeeklyReviewAction({
          decisionId: row.id, expectedVersion: row.version, kind, idempotencyKey: crypto.randomUUID(),
          ...(kind === "NOTE" ? { note: note[row.id] } : {}),
        });
        if (!result.ok) setError(result.message);
        else setNote((current) => ({ ...current, [row.id]: "" }));
        const refreshed = await readWeeklyReviewAction(project.id);
        if (refreshed.ok) setData(refreshed.value);
      } catch { setError("Chưa lưu được lần rà soát."); }
    });
  }

  function submitSignal() {
    setError("");
    start(async () => {
      try {
        const result = await addBalanceSignalAction({ programId: project.id, reason: signal });
        if (!result.ok) { setError(result.message); return; }
        setSignal("");
        const refreshed = await readWeeklyReviewAction(project.id);
        if (refreshed.ok) setData(refreshed.value);
        router.refresh();
      } catch { setError("Chưa ghi được phản ánh."); }
    });
  }

  return (
    <BalanceDialog title="Rà soát tuần" onClose={onClose}>
      {error && <p role="alert" className="mb-3 text-sm text-red-700">{error}</p>}
      {!data && !error && <p role="status" className="text-sm text-zinc-600">Đang tải rà soát…</p>}
      {data && <div className="space-y-4">
        {project.milestones.length > 0 && <div className="text-sm text-zinc-700">
          <h4 className="font-semibold">Mốc sắp tới</h4>
          <ul>{project.milestones.map(({ label, on }, i) => <li key={i}>{formatDayMonth(on)} · {label}</li>)}</ul>
        </div>}
        <section className="space-y-2" aria-label="Phản ánh hỗ trợ">
          <h4 className="text-sm font-semibold">Phản ánh hỗ trợ</h4>
          {data.signals.map((item) => <p key={item.id} className="break-words text-sm text-zinc-700">{item.reason} · {item.by} · {time.format(new Date(item.at))}</p>)}
          <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); submitSignal(); }}>
            <textarea className="tf-field min-w-0 flex-1" rows={2} maxLength={5000} required aria-label="Nội dung cần hỗ trợ" value={signal} onChange={(e) => setSignal(e.target.value)} />
            <button type="submit" disabled={pending || !signal.trim()} className="tf-button-secondary self-end">Ghi phản ánh</button>
          </form>
        </section>
        {data.suggestions.length > 0 && <section className="space-y-2 rounded-[10px] border border-zinc-200 p-3">
          <h4 className="text-sm font-semibold">Mảng đủ điều kiện rà kết thúc sớm</h4>
          {data.suggestions.map((scope) => <p key={scope.id} className="text-sm text-zinc-700">
            {scope.title} · {scope.retained.length ? "Còn trách nhiệm điều phối hoặc rà soát" : "Không có trách nhiệm phụ đang mở"}
          </p>)}
          {data.canReview && <button type="button" onClick={onAdjust} className="tf-button-secondary">Xem lại phân công</button>}
        </section>}
        <section className="space-y-3" aria-label="Quyết định hỗ trợ">
          <h4 className="text-sm font-semibold">Quyết định hỗ trợ</h4>
          {!data.rows.length && <p className="text-sm text-zinc-600">Chưa có quyết định hỗ trợ.</p>}
          {data.rows.map((row) => <article key={row.id} className="space-y-3 rounded-[10px] border border-zinc-200 p-3">
            <div>
              <h5 className="break-words text-sm font-semibold">{row.reason ?? "Quyết định hỗ trợ"}</h5>
              <p className="text-xs text-zinc-600">Từ {formatDayMonth(row.effectiveOn)} · {row.open ? "Đang theo dõi" : "Đã đóng theo dõi"}</p>
            </div>
            <Comparison value={row.comparison} />
            {row.handovers.length > 0 && <ul className="space-y-1 text-sm text-zinc-700">{row.handovers.map((handover) => <li key={handover.id} className="break-words">
              {handover.title} · {handoverLabels[handover.status] ?? handover.status}
              {handover.on && ` · ${handover.from ?? "Chưa gán"} → ${handover.to} · ${formatDayMonth(handover.on)}`}
            </li>)}</ul>}
            {row.history.length > 0 && <ul className="space-y-2 border-l border-zinc-200 pl-3 text-xs text-zinc-700" aria-label="Lịch sử rà soát">
              {row.history.map((entry) => <li key={entry.id} className="break-words">
                <strong>{names[entry.kind]}</strong> · {entry.by} · {time.format(new Date(entry.at))}
                {entry.note && <p className="mt-1 text-sm">{entry.note}</p>}
              </li>)}
            </ul>}
            {data.canReview && row.open && <div className="space-y-2">
              <textarea className="tf-field w-full" rows={2} maxLength={5000} aria-label="Ghi chú rà soát" value={note[row.id] ?? ""} onChange={(e) => setNote({ ...note, [row.id]: e.target.value })} />
              <div className="flex flex-wrap gap-2">
                <button className="tf-button-secondary" type="button" disabled={pending || !note[row.id]?.trim()} onClick={() => append(row, "NOTE")}>Lưu ghi chú</button>
                <button className="tf-button-secondary" type="button" disabled={pending} onClick={() => append(row, "UNCHANGED")}>{names.UNCHANGED}</button>
                <button className="tf-button-secondary" type="button" disabled={pending} onClick={() => append(row, "CLOSE")}>{names.CLOSE}</button>
              </div>
            </div>}
          </article>)}
        </section>
      </div>}
    </BalanceDialog>
  );
}
