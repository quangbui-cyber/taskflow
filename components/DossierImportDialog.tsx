"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FileSpreadsheet, Upload } from "lucide-react";
import type { DossierImportPreview } from "@/app/api/dossiers/import/route";
import DossierDialog from "@/components/DossierDialog";
import { Field } from "@/components/DossierFormDialog";
import { useInteraction } from "@/components/InteractionProvider";
import { formatMoney } from "@/lib/dossiers";

const NEW_CLIENT = "new";

async function post<T>(body: FormData): Promise<T> {
  const response = await fetch("/api/dossiers/import", { method: "POST", body });
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) {
    throw new Error(data.error ?? (response.status === 413 ? "File phải nhỏ hơn 4 MB." : "Không đọc được file. Vui lòng thử lại."));
  }
  return data;
}

export default function DossierImportDialog() {
  const router = useRouter();
  const { notify } = useInteraction();
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<DossierImportPreview | null>(null);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  function close() {
    setOpen(false);
    setFile(null);
    setPreview(null);
    setError("");
  }

  async function run(task: () => Promise<void>) {
    setPending(true);
    setError("");
    try {
      await task();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Không đọc được file.");
    } finally {
      setPending(false);
    }
  }

  function readFile(selected: File) {
    setFile(selected);
    setPreview(null);
    void run(async () => {
      const body = new FormData();
      body.append("file", selected);
      const data = await post<DossierImportPreview>(body);
      setPreview(data);
      setChoices(Object.fromEntries(data.sheets.map((sheet) => [sheet.name, sheet.clientId ?? NEW_CLIENT])));
    });
  }

  function save() {
    if (!file) return;
    void run(async () => {
      const body = new FormData();
      body.append("file", file);
      body.append("confirm", "1");
      body.append("clients", JSON.stringify(choices));
      const { saved } = await post<{ saved: number }>(body);
      notify({ message: `Đã thêm ${saved} hồ sơ.`, tone: "success" });
      close();
      router.refresh();
    });
  }

  const rows = preview?.sheets.flatMap((sheet) => sheet.rows) ?? [];
  const fresh = rows.filter((row) => !row.exists).length;

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="tf-button-secondary">
        <FileSpreadsheet size={16} aria-hidden="true" />
        Nhập từ Excel
      </button>
      {open && (
        <DossierDialog title="Nhập hồ sơ từ Excel" onClose={close} pending={pending} wide>
          <div className="space-y-5">
            <button
              type="button"
              data-autofocus
              disabled={pending}
              onClick={() => inputRef.current?.click()}
              className="flex min-h-24 w-full flex-col items-center justify-center gap-2 rounded-[14px] border border-dashed border-zinc-300 bg-zinc-50 px-4 py-5 text-sm font-semibold transition-colors hover:bg-zinc-100"
            >
              {pending && !preview ? (
                <span className="tf-spinner" aria-hidden="true" />
              ) : (
                <Upload size={20} className="text-brand-700" aria-hidden="true" />
              )}
              {file ? file.name : "Chọn file .xlsx"}
            </button>
            <input
              ref={inputRef}
              type="file"
              accept=".xlsx"
              className="sr-only"
              tabIndex={-1}
              aria-label="File Excel hồ sơ"
              onChange={(event) => {
                const selected = event.target.files?.[0];
                event.target.value = "";
                if (selected) readFile(selected);
              }}
            />
            {error && (
              <p role="alert" className="rounded-[10px] bg-red-50 px-3 py-2 text-sm text-red-700">
                {error}
              </p>
            )}
            {preview?.sheets.map((sheet) => (
              <section key={sheet.name} aria-label={sheet.name} className="space-y-3">
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <div>
                    <h3 className="font-semibold">
                      {sheet.name} <span className="font-normal text-zinc-500">{sheet.rows.length} hồ sơ</span>
                    </h3>
                    <p className="text-sm tabular-nums text-zinc-600">Chưa thu {formatMoney(sheet.receivable)}</p>
                  </div>
                  <div className="w-full sm:w-64">
                    <Field label="Khách hàng">
                      <select
                        className="tf-field"
                        value={choices[sheet.name]}
                        onChange={(event) => setChoices((current) => ({ ...current, [sheet.name]: event.target.value }))}
                      >
                        <option value={NEW_CLIENT}>Tạo khách mới “{sheet.name}”</option>
                        {preview.clients.map((client) => (
                          <option key={client.id} value={client.id}>
                            {client.name}
                          </option>
                        ))}
                      </select>
                    </Field>
                  </div>
                </div>
                <ul className="max-h-72 divide-y divide-zinc-100 overflow-y-auto rounded-[14px] border border-zinc-200 text-sm">
                  {sheet.rows.map((row) => (
                    <li key={row.key} className={`grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-0.5 px-4 py-2.5 sm:grid-cols-[minmax(0,1fr)_220px_110px_110px] ${row.exists ? "text-zinc-500" : ""}`}>
                      <span className="font-medium">{row.name}</span>
                      <span className="col-start-1 text-zinc-600 sm:col-start-auto">{row.exists ? "Đã có trong app" : row.next}</span>
                      <span className="col-start-1 text-zinc-500 sm:col-start-auto">
                        {row.ownerName ? (row.ownerMatched ? row.ownerName : `${row.ownerName} (chưa khớp)`) : ""}
                      </span>
                      <span className="col-start-2 row-start-1 text-right tabular-nums sm:col-start-4">{row.amount === null ? "Chưa có" : formatMoney(row.amount)}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
            {preview && (
              <div className="flex justify-end gap-2">
                <button type="button" onClick={close} disabled={pending} className="tf-button-secondary">
                  Huỷ
                </button>
                <button type="button" onClick={save} disabled={pending || fresh === 0} aria-busy={pending} className="tf-button-primary">
                  {pending && <span className="tf-spinner" aria-hidden="true" />}
                  {fresh === 0 ? "Không có hồ sơ mới" : `Thêm ${fresh} hồ sơ`}
                </button>
              </div>
            )}
          </div>
        </DossierDialog>
      )}
    </>
  );
}
