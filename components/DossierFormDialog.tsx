"use client";

import { startTransition, useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { saveDossier, type DossierState } from "@/app/actions/dossiers";
import DossierDialog from "@/components/DossierDialog";
import { useInteraction } from "@/components/InteractionProvider";
import { DOSSIER_LIMITS, DOSSIER_PROCESSES, formatMoney, type DossierProcess } from "@/lib/dossiers";

export type DossierFormOptions = {
  /** `process`: quy trình khách này đang dùng, để chọn sẵn. */
  clients: { id: string; name: string; process: DossierProcess | null }[];
  people: { id: string; name: string }[];
  projects: { id: string; name: string }[];
  events: string[];
};

export type DossierFormValues = {
  id: string;
  name: string;
  process: DossierProcess;
  clientId: string;
  projectId: string | null;
  ownerId: string | null;
  clientContact: string | null;
  eventName: string | null;
  eventStart: string | null;
  eventEnd: string | null;
  poNumber: string | null;
  netAmount: number | null;
  vatAmount: number | null;
  amount: number | null;
  driveFolderUrl: string | null;
  blocker: string | null;
  note: string | null;
};

const digits = (value: string) => value.replace(/\D/g, "").slice(0, 15);
export const typedMoney = (value: string) => (digits(value) ? formatMoney(Number(digits(value))) : "");
const money = (value: number | null) => (value === null ? "" : formatMoney(value));

export default function DossierFormDialog({
  options,
  dossier,
  onClose,
}: {
  options: DossierFormOptions;
  dossier?: DossierFormValues;
  onClose: () => void;
}) {
  const router = useRouter();
  const { notify } = useInteraction();
  const [state, action, pending] = useActionState<DossierState, FormData>(saveDossier, {});
  const [clientId, setClientId] = useState(dossier?.clientId ?? "");
  const [process, setProcess] = useState<DossierProcess>(dossier?.process ?? "CONTRACT");
  const [net, setNet] = useState(money(dossier?.netAmount ?? null));
  const [vat, setVat] = useState(money(dossier?.vatAmount ?? null));
  const [total, setTotal] = useState(money(dossier?.amount ?? null));

  useEffect(() => {
    if (!state.success) return;
    notify({ message: state.success, tone: "success" });
    onClose();
    if (!dossier && state.savedId) router.push(`/dossiers/${state.savedId}`);
    // Chỉ chạy khi có kết quả lưu mới.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  function changeNet(value: string) {
    const amount = Number(digits(value));
    setNet(typedMoney(value));
    setVat(digits(value) ? formatMoney(Math.round(amount * 0.08)) : "");
    setTotal(digits(value) ? formatMoney(amount + Math.round(amount * 0.08)) : "");
  }

  function changeVat(value: string) {
    setVat(typedMoney(value));
    if (net) setTotal(formatMoney(Number(digits(net)) + Number(digits(value))));
  }

  function changeTotal(value: string) {
    // Gõ thẳng tổng: phần tách VAT cũ không còn đúng nữa.
    setTotal(typedMoney(value));
    setNet("");
    setVat("");
  }

  return (
    <DossierDialog title={dossier ? "Sửa hồ sơ" : "Thêm hồ sơ"} onClose={onClose} pending={pending}>
      <form
        onSubmit={(event) => {
          // Tự gửi để React không xoá các ô vừa nhập khi lưu báo lỗi.
          event.preventDefault();
          const formData = new FormData(event.currentTarget);
          if (!pending) startTransition(() => action(formData));
        }}
        className="space-y-4"
      >
        {dossier && <input type="hidden" name="id" value={dossier.id} />}
        <Field label="Tên hồ sơ">
          <input name="name" required maxLength={DOSSIER_LIMITS.name} defaultValue={dossier?.name} className="tf-field" data-autofocus />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Khách hàng">
            <select
              name="clientId"
              required
              value={clientId}
              onChange={(event) => {
                setClientId(event.target.value);
                const usual = options.clients.find((client) => client.id === event.target.value)?.process;
                if (!dossier && usual) setProcess(usual);
              }}
              className="tf-field"
            >
              <option value="" disabled>
                Chọn khách hàng
              </option>
              {options.clients.map((client) => (
                <option key={client.id} value={client.id}>
                  {client.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Quy trình">
            <select
              name="process"
              value={process}
              onChange={(event) => setProcess(event.target.value as DossierProcess)}
              className="tf-field"
            >
              {DOSSIER_PROCESSES.map((item) => (
                <option key={item.key} value={item.key}>
                  {item.label}
                </option>
              ))}
            </select>
          </Field>
        </div>
        {process === "PO" && (
          <Field label="Mã PO">
            <input name="poNumber" maxLength={DOSSIER_LIMITS.po} defaultValue={dossier?.poNumber ?? ""} className="tf-field" />
          </Field>
        )}
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Trước VAT">
            <input name="netAmount" inputMode="numeric" value={net} onChange={(event) => changeNet(event.target.value)} className="tf-field tabular-nums" />
          </Field>
          <Field label="VAT">
            <input name="vatAmount" inputMode="numeric" value={vat} disabled={!net} onChange={(event) => changeVat(event.target.value)} className="tf-field tabular-nums disabled:bg-zinc-50" />
          </Field>
          <Field label="Tổng sau VAT">
            <input name="amount" inputMode="numeric" value={total} onChange={(event) => changeTotal(event.target.value)} className="tf-field tabular-nums" />
          </Field>
        </div>
        <Field label="Phụ trách">
          <select name="ownerId" defaultValue={dossier?.ownerId ?? ""} className="tf-field">
            <option value="">Chưa giao</option>
            {options.people.map((person) => (
              <option key={person.id} value={person.id}>
                {person.name}
              </option>
            ))}
          </select>
        </Field>
        {dossier && (
          <Field label="Đang vướng">
            <input name="blocker" maxLength={DOSSIER_LIMITS.blocker} defaultValue={dossier.blocker ?? ""} className="tf-field" />
          </Field>
        )}
        <details open={Boolean(dossier)} className="group">
          <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold text-brand-800">Thông tin thêm</summary>
          <div className="space-y-4 pt-2">
            <Field label="Đầu mối phía khách">
              <input name="clientContact" maxLength={DOSSIER_LIMITS.contact} defaultValue={dossier?.clientContact ?? ""} className="tf-field" />
            </Field>
            <Field label="Sự kiện">
              <input name="eventName" list="dossier-events" maxLength={DOSSIER_LIMITS.event} defaultValue={dossier?.eventName ?? ""} className="tf-field" />
              <datalist id="dossier-events">
                {options.events.map((event) => (
                  <option key={event} value={event} />
                ))}
              </datalist>
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Thực hiện từ ngày">
                <input type="date" name="eventStart" defaultValue={dossier?.eventStart ?? ""} className="tf-field" />
              </Field>
              <Field label="Đến ngày">
                <input type="date" name="eventEnd" defaultValue={dossier?.eventEnd ?? ""} className="tf-field" />
              </Field>
            </div>
            <Field label="Dự án">
              <select name="projectId" defaultValue={dossier?.projectId ?? ""} className="tf-field">
                <option value="">Chưa gắn</option>
                {options.projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Link thư mục Drive">
              <input type="url" name="driveFolderUrl" maxLength={DOSSIER_LIMITS.url} defaultValue={dossier?.driveFolderUrl ?? ""} className="tf-field" />
            </Field>
            <Field label="Ghi chú">
              <textarea name="note" rows={3} maxLength={DOSSIER_LIMITS.note} defaultValue={dossier?.note ?? ""} className="tf-field" />
            </Field>
          </div>
        </details>
        {state.error && (
          <p role="alert" className="rounded-[10px] bg-red-50 px-3 py-2 text-sm text-red-700">
            {state.error}
          </p>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} disabled={pending} className="tf-button-secondary">
            Huỷ
          </button>
          <button type="submit" disabled={pending} aria-busy={pending} className="tf-button-primary">
            {pending && <span className="tf-spinner" aria-hidden="true" />}
            {dossier ? "Lưu" : "Thêm hồ sơ"}
          </button>
        </div>
      </form>
    </DossierDialog>
  );
}

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block min-w-0">
      <span className="tf-label">{label}</span>
      {children}
    </label>
  );
}
