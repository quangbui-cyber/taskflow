"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { startTransition, useActionState, useEffect, useRef, useState, useTransition } from "react";
import { ArrowLeft, Check, ExternalLink, FileText, FolderOpen, Paperclip, Pencil, Trash2 } from "lucide-react";
import {
  clearDossierBlocker,
  completeDossierStep,
  deleteDossier,
  deleteDossierMoney,
  reopenDossierStep,
  saveDossierMoney,
  setDossierCancelled,
  type DossierState,
} from "@/app/actions/dossiers";
import DossierDialog from "@/components/DossierDialog";
import DossierFormDialog, {
  Field,
  typedMoney,
  type DossierFormOptions,
  type DossierFormValues,
} from "@/components/DossierFormDialog";
import { useInteraction } from "@/components/InteractionProvider";
import { uploadStoredFile } from "@/lib/fileUploadClient";
import {
  DOSSIER_LIMITS,
  formatDateKey,
  formatMoney,
  type DossierStepView,
  type DossierSummary,
  type StepState,
} from "@/lib/dossiers";

type MoneyItem = { id: string; date: string | null; amount: number; number?: string | null };
type FileItem = { id: string; step: string; name: string; url: string | null };
type Sibling = { id: string; name: string; expected: number | null; next: string };

type Editing =
  | { type: "form" }
  | { type: "step"; step: DossierStepView }
  | { type: "money"; kind: "invoice" | "receipt"; item?: MoneyItem };

const FILE_ACCEPT = ".pdf,.xml,.jpg,.jpeg,.png,.webp,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv";
const MARKER: Record<StepState, string> = {
  done: "bg-brand-400 text-brand-900",
  partial: "bg-amber-400",
  current: "border-2 border-brand-500 bg-white",
  open: "border-2 border-zinc-300 bg-white",
};

export default function DossierDetail({
  dossier,
  cancelled,
  clientName,
  ownerName,
  project,
  summary,
  invoices,
  receipts,
  files,
  siblings,
  options,
  canDelete,
  today,
  listSuffix,
}: {
  dossier: DossierFormValues;
  cancelled: boolean;
  clientName: string;
  ownerName: string | null;
  project: { id: string; name: string } | null;
  summary: DossierSummary;
  invoices: MoneyItem[];
  receipts: MoneyItem[];
  files: FileItem[];
  siblings: Sibling[];
  options: DossierFormOptions;
  canDelete: boolean;
  today: string;
  listSuffix: string;
}) {
  const router = useRouter();
  const { notify } = useInteraction();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [pending, startAction] = useTransition();
  const listHref = `/dossiers${listSuffix}`;

  function run(task: () => Promise<DossierState>, done?: () => void) {
    startAction(async () => {
      const result = await task();
      if (result.error) notify({ message: result.error, tone: "error" });
      else {
        if (result.success) notify({ message: result.success, tone: "success" });
        done?.();
      }
    });
  }

  const event = [formatDateKey(dossier.eventStart), dossier.eventEnd !== dossier.eventStart ? formatDateKey(dossier.eventEnd) : ""]
    .filter(Boolean)
    .join(" – ");
  const facts: [string, React.ReactNode][] = [
    ["Dự án", project ? <Link className="font-medium text-brand-800 hover:underline" href={`/projects/${project.id}`}>{project.name}</Link> : null],
    ["Sự kiện", dossier.eventName],
    ["Thực hiện", event],
    ["Đầu mối phía khách", dossier.clientContact],
    ["Phụ trách", ownerName ?? <span className="text-zinc-500">Chưa giao</span>],
  ];
  const outstanding = Math.max(0, Math.max(summary.expected ?? 0, summary.invoiced) - summary.received);

  return (
    <div className="space-y-6">
      <Link href={listHref} className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-zinc-600 transition-colors hover:text-zinc-950">
        <ArrowLeft size={16} aria-hidden="true" />
        Hồ sơ
      </Link>

      <header className="!mt-1 flex flex-wrap items-start justify-between gap-x-8 gap-y-4">
        <div className="min-w-0 flex-1 basis-80">
          <h1 className="tf-page-title">{dossier.name}</h1>
          <p className="mt-1 text-zinc-600">{[clientName, dossier.poNumber].filter(Boolean).join(" · ")}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {dossier.driveFolderUrl && (
            <a href={dossier.driveFolderUrl} target="_blank" rel="noreferrer" className="tf-button-secondary">
              <FolderOpen size={16} aria-hidden="true" />
              Mở trên Drive
            </a>
          )}
          <button type="button" onClick={() => setEditing({ type: "form" })} className="tf-button-secondary">
            <Pencil size={15} aria-hidden="true" />
            Sửa
          </button>
        </div>
      </header>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <section aria-label="Tiến độ" className="rounded-[18px] border border-zinc-200 bg-white p-5 shadow-sm sm:p-6">
          <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
            <h2 className={`text-lg font-semibold ${cancelled ? "text-zinc-500" : ""}`}>{cancelled ? "Đã huỷ" : summary.next}</h2>
            {cancelled ? (
              <button type="button" disabled={pending} onClick={() => run(() => setDossierCancelled(dossier.id, false))} className="tf-button-secondary">
                Mở lại hồ sơ
              </button>
            ) : dossier.blocker ? (
              <button type="button" disabled={pending} onClick={() => run(() => clearDossierBlocker(dossier.id))} className="tf-button-secondary">
                Đã xử lý xong
              </button>
            ) : (
              summary.waitingDays !== null &&
              summary.waitingDays > 0 && <span className="text-sm tabular-nums text-zinc-600">Đã chờ {summary.waitingDays} ngày</span>
            )}
          </div>
          <ol>
            {summary.steps.map((step, index) => (
              <Step
                key={step.key}
                dossierId={dossier.id}
                step={step}
                last={index === summary.steps.length - 1}
                locked={cancelled}
                pending={pending}
                files={files.filter((file) => file.step === step.key)}
                items={step.key === "INVOICE" ? invoices : step.key === "PAYMENT" ? receipts : []}
                onEdit={setEditing}
                onDeleteItem={(item) => {
                  const kind = step.key === "INVOICE" ? "invoice" : "receipt";
                  if (confirm(`Xoá ${kind === "invoice" ? "hoá đơn" : "khoản tiền"} ${formatMoney(item.amount)}?`)) {
                    run(() => deleteDossierMoney(dossier.id, kind, item.id));
                  }
                }}
              />
            ))}
          </ol>
        </section>

        <aside className="space-y-8 px-1 pt-1">
          <dl className="space-y-2 text-sm tabular-nums">
            {dossier.netAmount !== null && <Amount label="Trước VAT" value={dossier.netAmount} />}
            {dossier.vatAmount !== null && <Amount label="VAT" value={dossier.vatAmount} />}
            <div className="flex items-baseline justify-between gap-4">
              <dt className="text-zinc-600">Tổng</dt>
              <dd className={summary.expected === null ? "text-zinc-500" : "text-xl font-semibold"}>
                {summary.expected === null ? "Chưa có" : formatMoney(summary.expected)}
              </dd>
            </div>
            <Amount label="Đã thu" value={summary.received} />
            {summary.received > 0 && outstanding > 0 && <Amount label="Còn lại" value={outstanding} />}
          </dl>

          <dl className="space-y-3 text-sm">
            {facts.map(([label, value]) =>
              value ? (
                <div key={label}>
                  <dt className="text-zinc-500">{label}</dt>
                  <dd className="break-words">{value}</dd>
                </div>
              ) : null
            )}
          </dl>

          {dossier.note && (
            <section className="text-sm">
              <h2 className="text-zinc-500">Ghi chú</h2>
              <p className="whitespace-pre-line break-words">{dossier.note}</p>
            </section>
          )}

          {siblings.length > 1 && (
            <section className="text-sm">
              <h2 className="font-semibold">Cùng sự kiện</h2>
              <ul className="mt-2 space-y-1">
                {siblings.map((item) => (
                  <li key={item.id}>
                    <Link
                      href={`/dossiers/${item.id}${listSuffix}`}
                      prefetch={false}
                      aria-current={item.id === dossier.id ? "page" : undefined}
                      className={`-mx-2 flex items-start justify-between gap-3 rounded-[10px] px-2 py-2 transition-colors hover:bg-zinc-100 ${
                        item.id === dossier.id ? "bg-zinc-100" : ""
                      }`}
                    >
                      <span className="min-w-0">
                        <span className="block font-medium">{shortName(item.name, dossier.eventName)}</span>
                        <span className="text-zinc-500">{item.next}</span>
                      </span>
                      <span className="shrink-0 tabular-nums">{item.expected === null ? "Chưa có" : formatMoney(item.expected)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
              <div className="mt-2 flex justify-between border-t border-zinc-200 pt-2 font-semibold tabular-nums">
                <span>Tổng {siblings.length} hồ sơ</span>
                <span>{formatMoney(siblings.reduce((total, item) => total + (item.expected ?? 0), 0))}</span>
              </div>
            </section>
          )}

          {(!cancelled || canDelete) && (
            <div className="-ml-3 flex flex-wrap gap-2 text-sm font-medium">
              {!cancelled && (
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => {
                    if (confirm(`Huỷ hồ sơ “${dossier.name}”? Hồ sơ sẽ không còn tính vào tiền chưa thu.`)) {
                      run(() => setDossierCancelled(dossier.id, true));
                    }
                  }}
                  className="min-h-11 rounded-[10px] px-3 text-sm font-medium text-zinc-600 transition-colors hover:bg-zinc-100"
                >
                  Huỷ hồ sơ
                </button>
              )}
              {canDelete && (
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => {
                    if (confirm(`Xoá hẳn hồ sơ “${dossier.name}” cùng hoá đơn, khoản thu và tệp đã tải lên?`)) {
                      run(() => deleteDossier(dossier.id), () => router.push(listHref));
                    }
                  }}
                  className="min-h-11 rounded-[10px] px-3 text-sm font-medium text-red-700 transition-colors hover:bg-red-50"
                >
                  Xoá hồ sơ
                </button>
              )}
            </div>
          )}
        </aside>
      </div>

      {editing?.type === "form" && <DossierFormDialog options={options} dossier={dossier} onClose={() => setEditing(null)} />}
      {editing?.type === "step" && (
        <StepDialog
          dossierId={dossier.id}
          step={editing.step}
          today={today}
          onClose={() => setEditing(null)}
          onReopen={() => {
            const { key } = editing.step;
            setEditing(null);
            run(() => reopenDossierStep(dossier.id, key));
          }}
        />
      )}
      {editing?.type === "money" && (
        <MoneyDialog
          dossierId={dossier.id}
          kind={editing.kind}
          item={editing.item}
          suggested={editing.kind === "invoice" ? summary.uninvoiced : outstanding}
          today={today}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}

/** "Khai trương – sân khấu" trong nhóm "Khai trương" chỉ cần hiện "Sân khấu". */
function shortName(name: string, eventName: string | null) {
  const [prefix, ...rest] = name.split(" – ");
  const item = rest.join(" – ");
  return eventName?.startsWith(prefix) && item ? item[0].toLocaleUpperCase("vi") + item.slice(1) : name;
}

function Amount({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="text-zinc-600">{label}</dt>
      <dd>{formatMoney(value)}</dd>
    </div>
  );
}

const QUIET_BUTTON =
  "inline-flex min-h-9 items-center gap-1.5 rounded-[10px] px-2.5 text-sm font-medium text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-60";
const ICON_BUTTON =
  "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-60";

function Step({
  dossierId,
  step,
  last,
  locked,
  pending,
  files,
  items,
  onEdit,
  onDeleteItem,
}: {
  dossierId: string;
  step: DossierStepView;
  last: boolean;
  locked: boolean;
  pending: boolean;
  files: FileItem[];
  items: MoneyItem[];
  onEdit: (editing: Editing) => void;
  onDeleteItem: (item: MoneyItem) => void;
}) {
  const router = useRouter();
  const { notify } = useInteraction();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const done = step.state === "done";
  const active = step.state === "current" || step.state === "partial";
  const kind = step.key === "INVOICE" ? "invoice" : step.key === "PAYMENT" ? "receipt" : null;
  const stateLabel = done ? "Đã xong" : step.state === "partial" ? "Chưa đủ" : step.state === "current" ? "Đang tới bước này" : "Chưa làm";

  async function upload(selected: File[]) {
    setBusy(true);
    try {
      for (const file of selected) await uploadStoredFile({ target: "dossier", dossierId, step: step.key }, file);
      notify({ message: selected.length > 1 ? `Đã tải lên ${selected.length} tệp.` : "Đã tải tệp lên.", tone: "success" });
    } catch (error) {
      notify({ message: error instanceof Error ? error.message : "Không thể tải tệp lên.", tone: "error" });
    } finally {
      setBusy(false);
      router.refresh();
    }
  }

  async function removeFile(file: FileItem) {
    if (!confirm(`Xoá “${file.name}”?`)) return;
    setBusy(true);
    try {
      const response = await fetch(`/api/dossiers/${dossierId}/files/${file.id}`, { method: "DELETE" });
      if (!response.ok) throw new Error();
      notify({ message: "Đã xoá tệp.", tone: "success" });
    } catch {
      notify({ message: "Không xoá được tệp. Thử lại sau.", tone: "error" });
    } finally {
      setBusy(false);
      router.refresh();
    }
  }

  return (
    <li className="relative flex gap-4 pb-7 last:pb-0">
      {!last && <span aria-hidden="true" className={`absolute left-[11px] top-7 bottom-1 w-0.5 ${done ? "bg-brand-300" : "bg-zinc-200"}`} />}
      <span aria-hidden="true" className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${MARKER[step.state]}`}>
        {done && <Check size={14} strokeWidth={3} />}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex min-h-6 flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <h3 className={`text-[15px] ${done || active ? "font-semibold text-zinc-950" : "font-medium text-zinc-600"}`}>
            {step.label}
            <span className="sr-only">: {stateLabel}</span>
          </h3>
          {done && (
            <span className="flex items-center text-sm tabular-nums text-zinc-600">
              {!kind && formatDateKey(step.doneOn)}
              {!locked && (
                <span className="-my-1.5 ml-1 flex">
                  <button
                    type="button"
                    disabled={busy}
                    aria-busy={busy}
                    onClick={() => inputRef.current?.click()}
                    className={ICON_BUTTON}
                    title="Đính kèm tệp"
                    aria-label={`Đính kèm tệp cho ${step.label}`}
                  >
                    {busy ? <span className="tf-spinner" aria-hidden="true" /> : <Paperclip size={14} aria-hidden="true" />}
                  </button>
                  {!kind && (
                    <button
                      type="button"
                      onClick={() => onEdit({ type: "step", step })}
                      className={ICON_BUTTON}
                      title="Sửa"
                      aria-label={`Sửa bước ${step.label}`}
                    >
                      <Pencil size={14} aria-hidden="true" />
                    </button>
                  )}
                </span>
              )}
            </span>
          )}
        </div>

        {items.length > 0 && (
          <ul className="mt-2 space-y-0.5 text-sm tabular-nums">
            {items.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center gap-x-4">
                <span className="min-w-0 flex-1 break-words">
                  {kind === "invoice" ? (item.number ? `Hoá đơn ${item.number}` : "Hoá đơn chưa có số") : formatDateKey(item.date) || "Chưa rõ ngày"}
                  {kind === "invoice" && item.date && <span className="text-zinc-500"> · {formatDateKey(item.date)}</span>}
                </span>
                <span className="font-semibold">{formatMoney(item.amount)}</span>
                {!locked && kind && (
                  <span className="flex">
                    <button type="button" onClick={() => onEdit({ type: "money", kind, item })} className={ICON_BUTTON} aria-label={`Sửa khoản ${formatMoney(item.amount)}`}>
                      <Pencil size={14} aria-hidden="true" />
                    </button>
                    <button type="button" disabled={pending} onClick={() => onDeleteItem(item)} className={ICON_BUTTON} aria-label={`Xoá khoản ${formatMoney(item.amount)}`}>
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}

        {files.length > 0 && (
          <ul className="mt-1 text-sm">
            {files.map((file) => (
              <li key={file.id} className="flex items-center gap-1">
                <a
                  href={file.url ?? `/api/dossiers/${dossierId}/files/${file.id}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex min-h-9 min-w-0 items-center gap-2 text-brand-800 hover:underline"
                >
                  {file.url ? (
                    <ExternalLink size={15} className="shrink-0" aria-hidden="true" />
                  ) : (
                    <FileText size={15} className="shrink-0" aria-hidden="true" />
                  )}
                  <span className="truncate">{file.name}</span>
                </a>
                {!locked && (
                  <button type="button" disabled={busy} onClick={() => removeFile(file)} className={ICON_BUTTON} aria-label={`Xoá ${file.name}`}>
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}

        {!locked && (!done || kind === "invoice") && (
          <div className="mt-2 flex flex-wrap items-center gap-1 text-sm font-medium">
            {kind && (
              <button
                type="button"
                onClick={() => onEdit({ type: "money", kind })}
                className={active ? "tf-button-primary mr-1" : `${QUIET_BUTTON} -ml-2.5`}
              >
                {kind === "invoice" ? "Thêm hoá đơn" : "Ghi nhận tiền về"}
              </button>
            )}
            {!kind && !done && (
              <button
                type="button"
                onClick={() => onEdit({ type: "step", step })}
                className={active ? "tf-button-primary mr-1" : `${QUIET_BUTTON} -ml-2.5`}
              >
                {step.action}
              </button>
            )}
            {!done && (
              <button type="button" disabled={busy} aria-busy={busy} onClick={() => inputRef.current?.click()} className={QUIET_BUTTON}>
                {busy ? <span className="tf-spinner" aria-hidden="true" /> : <Paperclip size={14} aria-hidden="true" />}
                Đính kèm tệp
              </button>
            )}
          </div>
        )}
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={FILE_ACCEPT}
          className="sr-only"
          tabIndex={-1}
          aria-label={`Tệp cho bước ${step.label}`}
          onChange={(event) => {
            const selected = [...(event.target.files ?? [])];
            event.target.value = "";
            if (selected.length > 0) void upload(selected);
          }}
        />
      </div>
    </li>
  );
}

/** Form nhỏ trong hộp thoại: gửi action, báo lỗi tại chỗ, xong thì đóng. */
function ActionForm({
  title,
  action,
  onClose,
  secondary,
  children,
}: {
  title: string;
  action: (prev: DossierState, formData: FormData) => Promise<DossierState>;
  onClose: () => void;
  /** Nút đặt bên trái, tách khỏi Huỷ / Lưu. */
  secondary?: React.ReactNode;
  children: React.ReactNode;
}) {
  const { notify } = useInteraction();
  const [state, submit, pending] = useActionState<DossierState, FormData>(action, {});
  useEffect(() => {
    if (!state.success) return;
    notify({ message: state.success, tone: "success" });
    onClose();
    // Chỉ chạy khi có kết quả lưu mới.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  return (
    <DossierDialog title={title} onClose={onClose} pending={pending}>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          const formData = new FormData(event.currentTarget);
          if (!pending) startTransition(() => submit(formData));
        }}
      >
        {children}
        {state.error && (
          <p role="alert" className="rounded-[10px] bg-red-50 px-3 py-2 text-sm text-red-700">
            {state.error}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2 pt-2 text-sm font-medium">
          {secondary}
          <button type="button" onClick={onClose} disabled={pending} className="tf-button-secondary">
            Huỷ
          </button>
          <button type="submit" disabled={pending} aria-busy={pending} className="tf-button-primary">
            {pending && <span className="tf-spinner" aria-hidden="true" />}
            Lưu
          </button>
        </div>
      </form>
    </DossierDialog>
  );
}

function StepDialog({
  dossierId,
  step,
  today,
  onClose,
  onReopen,
}: {
  dossierId: string;
  step: DossierStepView;
  today: string;
  onClose: () => void;
  onReopen: () => void;
}) {
  return (
    <ActionForm
      title={step.label}
      action={completeDossierStep}
      onClose={onClose}
      secondary={
        step.state === "done" && (
          <button type="button" onClick={onReopen} className={`${QUIET_BUTTON} -ml-2.5 mr-auto`}>
            Đánh dấu chưa xong
          </button>
        )
      }
    >
      <input type="hidden" name="dossierId" value={dossierId} />
      <input type="hidden" name="step" value={step.key} />
      <Field label="Ngày">
        <input
          type="date"
          name="date"
          max={today}
          defaultValue={step.state === "done" ? (step.doneOn ?? "") : today}
          className="tf-field"
          data-autofocus
        />
      </Field>
    </ActionForm>
  );
}

function MoneyDialog({
  dossierId,
  kind,
  item,
  suggested,
  today,
  onClose,
}: {
  dossierId: string;
  kind: "invoice" | "receipt";
  item?: MoneyItem;
  suggested: number;
  today: string;
  onClose: () => void;
}) {
  const [amount, setAmount] = useState(() => {
    const value = item?.amount ?? suggested;
    return value > 0 ? formatMoney(value) : "";
  });
  const invoice = kind === "invoice";
  const title = invoice ? (item ? "Sửa hoá đơn" : "Thêm hoá đơn") : item ? "Sửa khoản tiền về" : "Ghi nhận tiền về";
  return (
    <ActionForm title={title} action={saveDossierMoney} onClose={onClose}>
      <input type="hidden" name="dossierId" value={dossierId} />
      <input type="hidden" name="kind" value={kind} />
      {item && <input type="hidden" name="id" value={item.id} />}
      {invoice && (
        <Field label="Số hoá đơn">
          <input name="number" maxLength={DOSSIER_LIMITS.invoiceNumber} defaultValue={item?.number ?? ""} className="tf-field" data-autofocus />
        </Field>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={invoice ? "Số tiền sau VAT" : "Số tiền"}>
          <input
            name="amount"
            required
            inputMode="numeric"
            value={amount}
            onChange={(event) => setAmount(typedMoney(event.target.value))}
            className="tf-field tabular-nums"
            {...(invoice ? {} : { "data-autofocus": true })}
          />
        </Field>
        <Field label={invoice ? "Ngày xuất" : "Ngày tiền về"}>
          <input type="date" name="date" max={today} defaultValue={item ? (item.date ?? "") : today} className="tf-field" />
        </Field>
      </div>
    </ActionForm>
  );
}
