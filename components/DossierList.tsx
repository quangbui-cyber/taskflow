"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Plus } from "lucide-react";
import DossierFormDialog, { type DossierFormOptions } from "@/components/DossierFormDialog";
import DossierImportDialog from "@/components/DossierImportDialog";
import { formatMoney, type DossierGroup, type StepState } from "@/lib/dossiers";

export type DossierRow = {
  id: string;
  name: string;
  client: { id: string; name: string };
  code: string;
  group: DossierGroup;
  steps: { key: string; label: string; state: StepState }[];
  currentLabel: string;
  next: string;
  ownerName: string | null;
  waitingDays: number | null;
  expected: number | null;
};

export type DossierTotals = {
  receivable: number;
  uninvoiced: number;
  byClient: { id: string; name: string; receivable: number }[];
};

export const DOSSIER_FILTERS = [
  { key: "todo", label: "Cần làm", empty: "Không có hồ sơ nào cần làm." },
  { key: "wait", label: "Chờ khách", empty: "Không có hồ sơ nào đang chờ khách." },
  { key: "run", label: "Đang chạy", empty: "Không có chương trình nào đang chạy." },
  { key: "paid", label: "Đã thu", empty: "Chưa có hồ sơ nào thu đủ." },
  { key: "all", label: "Tất cả", empty: "Chưa có hồ sơ nào." },
] as const;
type FilterKey = (typeof DOSSIER_FILTERS)[number]["key"];

const LONG_WAIT_DAYS = 60;
const BAR_COLORS = ["bg-brand-700", "bg-brand-400", "bg-zinc-300", "bg-zinc-400"];
const STEP_COLORS: Record<StepState, string> = {
  done: "bg-brand-500",
  partial: "bg-amber-400",
  current: "bg-brand-200",
  open: "bg-zinc-200",
};

export default function DossierList({
  rows,
  totals,
  options,
  canImport,
  initialFilter,
  initialClientId,
}: {
  rows: DossierRow[];
  totals: DossierTotals;
  options: DossierFormOptions;
  canImport: boolean;
  initialFilter: string;
  initialClientId: string;
}) {
  const [filter, setFilter] = useState<FilterKey>(
    () => DOSSIER_FILTERS.find((item) => item.key === initialFilter)?.key ?? "todo"
  );
  const [clientId, setClientId] = useState(() => (rows.some((row) => row.client.id === initialClientId) ? initialClientId : ""));
  const [adding, setAdding] = useState(false);

  const query = new URLSearchParams();
  if (filter !== "todo") query.set("status", filter);
  if (clientId) query.set("client", clientId);
  const suffix = query.size > 0 ? `?${query}` : "";
  useEffect(() => {
    // Giữ bộ lọc trên địa chỉ để quay lại từ trang chi tiết vẫn đúng chỗ đang xem.
    window.history.replaceState(null, "", `/dossiers${suffix}`);
  }, [suffix]);

  const ofClient = clientId ? rows.filter((row) => row.client.id === clientId) : rows;
  const count = (key: FilterKey) => (key === "all" ? ofClient.length : ofClient.filter((row) => row.group === key).length);
  const shown = filter === "all" ? ofClient : ofClient.filter((row) => row.group === filter);

  const clients = [...new Map(rows.map((row) => [row.client.id, row.client.name])).entries()]
    .map(([id, name]) => ({ id, name, count: rows.filter((row) => row.client.id === id).length }))
    .sort((a, b) => a.name.localeCompare(b.name, "vi"));

  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="tf-page-title">Hồ sơ</h1>
        <div className="flex flex-wrap gap-2">
          {canImport && <DossierImportDialog />}
          <button type="button" onClick={() => setAdding(true)} className="tf-button-primary">
            <Plus size={16} aria-hidden="true" />
            Thêm hồ sơ
          </button>
        </div>
      </header>

      {rows.length === 0 ? (
        <div className="tf-empty">Chưa có hồ sơ nào.</div>
      ) : (
        <>
          <Totals totals={totals} />
          <div className="space-y-3 pt-2">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div role="group" aria-label="Lọc theo tình trạng" className="-mx-1 flex max-w-full flex-wrap gap-1 text-sm font-semibold">
                {DOSSIER_FILTERS.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    aria-pressed={filter === item.key}
                    onClick={() => setFilter(item.key)}
                    className={`min-h-11 rounded-[10px] px-3 text-sm font-semibold transition-colors ${
                      filter === item.key ? "bg-brand-100 text-brand-900" : "text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900"
                    }`}
                  >
                    {item.label} <span className="font-normal tabular-nums">{count(item.key)}</span>
                  </button>
                ))}
              </div>
              <ClientFilter clients={clients} total={rows.length} value={clientId} onChange={setClientId} />
            </div>

            {shown.length === 0 ? (
              <div className="tf-empty">{DOSSIER_FILTERS.find((item) => item.key === filter)?.empty}</div>
            ) : (
              <Rows rows={shown} suffix={suffix} />
            )}
          </div>
        </>
      )}
      {adding && <DossierFormDialog options={options} onClose={() => setAdding(false)} />}
    </>
  );
}

function Totals({ totals }: { totals: DossierTotals }) {
  const top = totals.byClient.slice(0, 3);
  const rest = totals.byClient.slice(3).reduce((sum, client) => sum + client.receivable, 0);
  const parts = [...top, ...(rest > 0 ? [{ id: "rest", name: "Khách khác", receivable: rest }] : [])];
  return (
    <section aria-label="Tiền chưa thu" className="flex flex-wrap items-end gap-x-14 gap-y-5">
      <div>
        <div className="text-sm text-zinc-600">Đã xuất hoá đơn, chưa thu</div>
        <div className="text-3xl font-semibold tabular-nums tracking-tight sm:text-4xl">{formatMoney(totals.receivable)}</div>
      </div>
      <div>
        <div className="text-sm text-zinc-600">Chưa xuất hoá đơn</div>
        <div className="text-xl font-semibold tabular-nums sm:text-2xl">{formatMoney(totals.uninvoiced)}</div>
      </div>
      {parts.length > 0 && (
        <div className="min-w-0 flex-1 basis-80">
          <div aria-hidden="true" className="flex h-2.5 gap-0.5 overflow-hidden rounded-full">
            {parts.map((part, index) => (
              <div key={part.id} className={BAR_COLORS[index]} style={{ width: `${(part.receivable / totals.receivable) * 100}%` }} />
            ))}
          </div>
          <ul className="mt-2.5 flex flex-wrap gap-x-6 gap-y-1 text-sm">
            {parts.map((part, index) => (
              <li key={part.id} className="flex items-center gap-2">
                <span aria-hidden="true" className={`h-2.5 w-2.5 rounded-[3px] ${BAR_COLORS[index]}`} />
                <span className="text-zinc-600">{part.name}</span>
                <span className="font-semibold tabular-nums">{formatMoney(part.receivable)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function ClientFilter({
  clients,
  total,
  value,
  onChange,
}: {
  clients: { id: string; name: string; count: number }[];
  total: number;
  value: string;
  onChange: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const items = [{ id: "", name: "Tất cả khách hàng", count: total }, ...clients];
  const selected = items.find((item) => item.id === value) ?? items[0];

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setOpen(false);
      buttonRef.current?.focus();
    }
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative w-full text-sm sm:w-60">
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-label={`Khách hàng: ${selected.name}`}
        onClick={() => setOpen((current) => !current)}
        className="flex min-h-11 w-full items-center justify-between gap-2 rounded-[10px] border border-zinc-300 bg-white px-3.5 text-sm font-semibold transition-colors hover:bg-zinc-50"
      >
        <span className="truncate font-semibold">{selected.name}</span>
        <ChevronDown size={16} aria-hidden="true" className={`shrink-0 text-zinc-500 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div
          role="group"
          aria-label="Khách hàng"
          className="tf-popover-enter absolute inset-x-0 top-12 z-20 max-h-80 overflow-y-auto rounded-[14px] border border-zinc-200 bg-white p-1.5 shadow-lg"
        >
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={item.id === value}
              onClick={() => {
                onChange(item.id);
                setOpen(false);
                buttonRef.current?.focus();
              }}
              className={`flex min-h-11 w-full items-center gap-2 rounded-[10px] px-2.5 text-left transition-colors hover:bg-zinc-50 ${
                item.id === value ? "bg-zinc-50" : ""
              }`}
            >
              <span className={`min-w-0 flex-1 truncate ${item.id === value ? "font-semibold" : ""}`}>{item.name}</span>
              {item.id === value && <Check size={15} className="text-brand-700" aria-hidden="true" />}
              <span className="font-normal tabular-nums text-zinc-500">{item.count}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Progress({ row }: { row: DossierRow }) {
  return (
    <div>
      <div aria-hidden="true" className="flex gap-1">
        {row.steps.map((step) => (
          <span key={step.key} title={step.label} className={`h-1.5 flex-1 rounded-full ${STEP_COLORS[step.state]}`} />
        ))}
      </div>
      <div className="mt-1.5 text-[13px] text-zinc-600">{row.currentLabel}</div>
    </div>
  );
}

function subtitle(row: DossierRow) {
  return [row.client.name, row.code].filter(Boolean).join(" · ");
}

function Waiting({ days }: { days: number | null }) {
  if (days === null) return null;
  return <span className={`whitespace-nowrap ${days > LONG_WAIT_DAYS ? "font-semibold text-amber-800" : "text-zinc-600"}`}>{days} ngày</span>;
}

function Rows({ rows, suffix }: { rows: DossierRow[]; suffix: string }) {
  return (
    <>
      <div className="hidden overflow-hidden rounded-[16px] border border-zinc-200 bg-white shadow-sm lg:block">
        <table className="w-full table-fixed text-sm">
          <thead className="text-left text-[13px] text-zinc-500">
            <tr className="border-b border-zinc-200">
              <th scope="col" className="w-[29%] px-4 py-3 font-medium">Hồ sơ</th>
              <th scope="col" className="w-[17%] px-4 py-3 font-medium">Tiến độ</th>
              <th scope="col" className="w-[20%] px-4 py-3 font-medium">Việc tiếp theo</th>
              <th scope="col" className="w-[11%] px-4 py-3 font-medium">Phụ trách</th>
              <th scope="col" className="w-[10%] px-4 py-3 text-right font-medium">Đã chờ</th>
              <th scope="col" className="w-[13%] px-4 py-3 text-right font-medium">Số tiền</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100">
            {rows.map((row) => (
              <tr key={row.id} className="relative transition-colors hover:bg-zinc-50">
                <th scope="row" className="px-4 py-3.5 text-left font-normal">
                  <Link
                    href={`/dossiers/${row.id}${suffix}`}
                    prefetch={false}
                    className="font-semibold text-zinc-950 after:absolute after:inset-0"
                  >
                    {row.name}
                  </Link>
                  <div className="truncate text-[13px] text-zinc-500">{subtitle(row)}</div>
                </th>
                <td className="px-4 py-3.5"><Progress row={row} /></td>
                <td className="px-4 py-3.5">{row.next}</td>
                <td className={`px-4 py-3.5 ${row.ownerName ? "" : "text-zinc-500"}`}>{row.ownerName ?? "Chưa giao"}</td>
                <td className="px-4 py-3.5 text-right tabular-nums"><Waiting days={row.waitingDays} /></td>
                <td className={`px-4 py-3.5 text-right tabular-nums ${row.expected === null ? "text-zinc-500" : "font-semibold"}`}>
                  {row.expected === null ? "Chưa có" : formatMoney(row.expected)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ul className="space-y-3 lg:hidden">
        {rows.map((row) => (
          <li key={row.id}>
            <Link
              href={`/dossiers/${row.id}${suffix}`}
              prefetch={false}
              className="block space-y-3 rounded-[16px] border border-zinc-200 bg-white p-4 shadow-sm"
            >
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <div className="font-semibold text-zinc-950">{row.name}</div>
                  <div className="text-[13px] text-zinc-500">{subtitle(row)}</div>
                </div>
                <div className={`shrink-0 tabular-nums ${row.expected === null ? "text-sm text-zinc-500" : "font-semibold"}`}>
                  {row.expected === null ? "Chưa có" : formatMoney(row.expected)}
                </div>
              </div>
              <Progress row={row} />
              <div className="flex items-baseline justify-between gap-4 text-sm">
                <span className="font-medium">{row.next}</span>
                <span className="shrink-0 tabular-nums"><Waiting days={row.waitingDays} /></span>
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
