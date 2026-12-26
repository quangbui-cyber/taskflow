"use client";

import { useCallback, useEffect, useMemo, useState, useTransition, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { Cake, Dices, FileUp, TriangleAlert, UserPlus, X } from "lucide-react";
import { createEmployee, sendBirthdayTestEmail } from "@/app/actions/employeeRecords";
import { useInteraction } from "@/components/InteractionProvider";
import { RecordFields } from "@/components/people/RecordForm";
import { FIELD_LIMITS, type HrImportPreviewRow } from "@/lib/employeeRecords";
import { MIN_PASSWORD_LENGTH } from "@/lib/password";
import { ROLE_LABELS, USER_ROLES } from "@/lib/roles";

const subscribeMounted = () => () => {};

function Dialog({
  title,
  labelledBy,
  onClose,
  busy,
  wide = false,
  children,
}: {
  title: string;
  labelledBy: string;
  onClose: () => void;
  busy: boolean;
  wide?: boolean;
  children: React.ReactNode;
}) {
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previous;
      document.removeEventListener("keydown", onKey);
    };
  }, [busy, onClose]);

  if (typeof document === "undefined") return null;

  return createPortal(
    <div
      className="tf-overlay-enter fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-zinc-950/45 p-4 sm:p-6"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        className={`tf-modal-enter my-auto max-h-[calc(100vh-32px)] w-full overflow-y-auto rounded-[12px] border border-zinc-200 bg-white shadow-2xl ${
          wide ? "max-w-4xl" : "max-w-xl"
        }`}
      >
        <header className="flex items-start justify-between gap-4 border-b border-zinc-200 px-5 py-4">
          <h2 id={labelledBy} className="text-lg font-semibold text-zinc-900">
            {title}
          </h2>
          <button
            type="button"
            className="tf-icon-button shrink-0"
            onClick={onClose}
            disabled={busy}
            aria-label="Đóng"
          >
            <X size={19} aria-hidden="true" />
          </button>
        </header>
        {children}
      </section>
    </div>,
    document.body
  );
}

function randomPassword() {
  const alphabet = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const bytes = new Uint32Array(10);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (value) => alphabet[value % alphabet.length]).join("");
}

/** Tạo nhân sự mới: tài khoản đăng nhập kèm hồ sơ. Chỉ Admin chọn được vai trò. */
function CreateEmployeeDialog({ canChooseRole, onClose }: { canChooseRole: boolean; onClose: () => void }) {
  const router = useRouter();
  const { notify } = useInteraction();
  const [pending, startTransition] = useTransition();
  const [password, setPassword] = useState("");

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    startTransition(async () => {
      const result = await createEmployee({}, formData);
      notify({
        message: result.error ?? result.success ?? "Đã tạo nhân sự.",
        tone: result.error ? "error" : "success",
      });
      if (result.error) return;
      onClose();
      router.push(`/hr/${result.userId}`);
    });
  }

  return (
    <Dialog title="Thêm nhân sự" labelledBy="hr-create" onClose={onClose} busy={pending}>
      <form onSubmit={submit} className="grid gap-4 px-5 py-5 sm:grid-cols-2">
        <label className="block">
          <span className="tf-label">Họ tên trên giấy tờ</span>
          <input name="fullName" required maxLength={FIELD_LIMITS.fullName} autoFocus className="tf-field" />
        </label>
        <label className="block">
          <span className="tf-label">Email đăng nhập</span>
          <input
            name="email"
            type="email"
            required
            maxLength={200}
            autoComplete="off"
            placeholder="ten@creativestation.vn"
            className="tf-field"
          />
        </label>
        <div className={canChooseRole ? "" : "sm:col-span-2"}>
          <label className="tf-label" htmlFor="hr-create-password">
            Mật khẩu tạm
          </label>
          <div className="flex gap-2">
            <input
              id="hr-create-password"
              name="password"
              required
              minLength={MIN_PASSWORD_LENGTH}
              autoComplete="new-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className="tf-field min-w-0"
            />
            <button
              type="button"
              className="tf-icon-button shrink-0"
              onClick={() => setPassword(randomPassword())}
              aria-label="Tạo mật khẩu ngẫu nhiên"
              title="Tạo mật khẩu ngẫu nhiên"
            >
              <Dices size={17} aria-hidden="true" />
            </button>
          </div>
        </div>
        {canChooseRole && (
          <label className="block">
            <span className="tf-label">Vai trò</span>
            <select name="role" defaultValue="USER" className="tf-field">
              {USER_ROLES.map((key) => (
                <option key={key} value={key}>
                  {ROLE_LABELS[key]}
                </option>
              ))}
            </select>
          </label>
        )}

        <div className="border-t border-zinc-100 sm:col-span-2" />

        <RecordFields />
        <div className="flex items-end justify-end gap-2.5 sm:col-span-2">
          <button type="button" className="tf-button-secondary" onClick={onClose} disabled={pending}>
            Huỷ
          </button>
          <button type="submit" className="tf-button-primary" disabled={pending} aria-busy={pending}>
            {pending ? <span className="tf-spinner" aria-hidden="true" /> : null}
            {pending ? "Đang tạo…" : "Thêm nhân sự"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

export function CreateEmployeeButton({ canChooseRole }: { canChooseRole: boolean }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <button type="button" className="tf-button-primary" onClick={() => setOpen(true)}>
        <UserPlus size={17} aria-hidden="true" />
        Thêm nhân sự
      </button>
      {open && <CreateEmployeeDialog canChooseRole={canChooseRole} onClose={close} />}
    </>
  );
}

const OUTCOME_LABEL: Record<HrImportPreviewRow["outcome"], string> = {
  match: "Sẽ cập nhật",
  "no-account": "Chưa có tài khoản",
  left: "Đã nghỉ việc",
};

export function BirthdayTestButton() {
  const { notify } = useInteraction();
  const [pending, startTransition] = useTransition();
  return (
    <button
      type="button"
      className="tf-button-secondary !min-h-10 text-sm"
      disabled={pending}
      aria-busy={pending}
      onClick={() =>
        startTransition(async () => {
          const result = await sendBirthdayTestEmail();
          notify({
            message: result.error ?? result.success ?? "Đã gửi.",
            tone: result.error ? "error" : "success",
          });
        })
      }
    >
      {pending ? <span className="tf-spinner" aria-hidden="true" /> : <Cake size={17} aria-hidden="true" />}
      Gửi thử thư sinh nhật
    </button>
  );
}

export function HrImportButton() {
  const router = useRouter();
  const { notify } = useInteraction();
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<{ rows: HrImportPreviewRow[]; matchCount: number } | null>(
    null
  );
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  function close() {
    setOpen(false);
    setFile(null);
    setPreview(null);
    setError("");
  }

  async function send(confirm: boolean) {
    if (!file) return;
    setBusy(true);
    setError("");
    try {
      const body = new FormData();
      body.set("file", file);
      if (confirm) body.set("confirm", "1");
      const response = await fetch("/api/hr/import", { method: "POST", body });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(data.error ?? "Không nhập được file.");
        return;
      }
      if (confirm) {
        notify({ message: `Đã cập nhật hồ sơ cho ${data.saved} nhân sự.`, tone: "success" });
        router.refresh();
        close();
      } else {
        setPreview({ rows: data.rows, matchCount: data.matchCount });
      }
    } catch {
      setError("Mất kết nối. Vui lòng thử lại.");
    } finally {
      setBusy(false);
    }
  }

  const sorted = useMemo(() => {
    const order = { match: 0, "no-account": 1, left: 2 } as const;
    return [...(preview?.rows ?? [])].sort((a, b) => order[a.outcome] - order[b.outcome]);
  }, [preview]);

  return (
    <>
      <button type="button" className="tf-button-secondary" onClick={() => setOpen(true)}>
        <FileUp size={17} aria-hidden="true" />
        Nhập từ Excel
      </button>
      {open && (
        <Dialog
          title="Nhập hồ sơ từ file Excel"
          labelledBy="hr-import-title"
          onClose={close}
          busy={busy}
          wide
        >
          <div className="space-y-4 px-5 py-5">
            <input
              type="file"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              onChange={(event) => {
                setFile(event.target.files?.[0] ?? null);
                setPreview(null);
                setError("");
              }}
              className="block w-full text-sm file:mr-3 file:rounded-[8px] file:border-0 file:bg-brand-100 file:px-3 file:py-2 file:text-sm file:font-semibold file:text-brand-800"
            />
            {error && (
              <p className="rounded-[8px] bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
                {error}
              </p>
            )}
            {preview && (
              <div className="space-y-2">
                <p className="text-sm font-semibold text-zinc-900">
                  {preview.matchCount} nhân sự sẽ được cập nhật · {preview.rows.length - preview.matchCount}{" "}
                  dòng bỏ qua
                </p>
                <div className="max-h-[50vh] overflow-auto rounded-[8px] border border-zinc-200">
                  <table className="w-full min-w-[640px] text-left text-[13px]">
                    <thead className="sticky top-0 bg-zinc-50 text-xs text-zinc-600">
                      <tr>
                        <th className="px-3 py-2 font-semibold">Nhân sự</th>
                        <th className="px-3 py-2 font-semibold">Kết quả</th>
                        <th className="px-3 py-2 font-semibold">Ngày sinh</th>
                        <th className="px-3 py-2 font-semibold">Giới tính</th>
                        <th className="px-3 py-2 font-semibold">CCCD</th>
                        <th className="px-3 py-2 font-semibold">Bắt đầu</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sorted.map((row) => (
                        <tr key={row.key} className="border-t border-zinc-100 align-top">
                          <td className="px-3 py-2">
                            <b className="block text-zinc-900">{row.fullName}</b>
                            <span className="text-xs text-zinc-500">{row.email || "Không có email"}</span>
                            {row.warnings.map((warning) => (
                              <span key={warning} className="mt-1 flex items-center gap-1 text-xs text-amber-700">
                                <TriangleAlert size={12} aria-hidden="true" />
                                {warning}
                              </span>
                            ))}
                          </td>
                          <td className="px-3 py-2">
                            <span
                              className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${
                                row.outcome === "match"
                                  ? "bg-brand-100 text-brand-800"
                                  : "bg-zinc-100 text-zinc-600"
                              }`}
                            >
                              {OUTCOME_LABEL[row.outcome]}
                            </span>
                          </td>
                          <td className="px-3 py-2 tabular-nums">{row.dateOfBirth}</td>
                          <td className="px-3 py-2">{row.gender}</td>
                          <td className="px-3 py-2 tabular-nums">{row.idNumberMasked}</td>
                          <td className="px-3 py-2 tabular-nums">{row.startDate}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
            <div className="flex justify-end gap-2.5">
              <button type="button" className="tf-button-secondary" onClick={close} disabled={busy}>
                Huỷ
              </button>
              {preview ? (
                <button
                  type="button"
                  className="tf-button-primary"
                  disabled={busy || preview.matchCount === 0}
                  onClick={() => send(true)}
                  aria-busy={busy}
                >
                  {busy && <span className="tf-spinner" aria-hidden="true" />}
                  Lưu {preview.matchCount} hồ sơ
                </button>
              ) : (
                <button
                  type="button"
                  className="tf-button-primary"
                  disabled={busy || !file}
                  onClick={() => send(false)}
                  aria-busy={busy}
                >
                  {busy && <span className="tf-spinner" aria-hidden="true" />}
                  Xem trước
                </button>
              )}
            </div>
          </div>
        </Dialog>
      )}
    </>
  );
}
