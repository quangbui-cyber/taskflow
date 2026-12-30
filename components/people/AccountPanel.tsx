"use client";

import { useEffect, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { CirclePause, KeyRound, Mail, RotateCcw, Save, Trash2 } from "lucide-react";
import {
  changeUserEmail,
  deleteUser,
  resetPassword,
  setUserActive,
  setUserDuty,
  setUserFeature,
  updateUserProfile,
  type AdminState,
} from "@/app/actions/admin";
import AvatarUploader from "@/components/AvatarUploader";
import { useInteraction } from "@/components/InteractionProvider";
import UserPicker, { type UserPickerOption } from "@/components/UserPicker";
import type { AccountFeature } from "@/lib/accountFeatures";
import { MIN_PASSWORD_LENGTH } from "@/lib/password";
import { ROLE_LABELS, USER_ROLES } from "@/lib/roles";

export type AccountDetails = {
  id: string;
  name: string;
  email: string;
  role: string;
  avatarUrl: string | null;
  isActive: boolean;
  isHrManager: boolean;
  isLeaveManager: boolean;
  isAccount: boolean;
  openOwnedProjectCount: number;
  openAssignedTaskCount: number;
};

export type AccountFeatureState = {
  key: AccountFeature;
  label: string;
  description: string;
  enabled: boolean;
  /** Lý do không đổi được, ví dụ công tắc tổng đang tắt. */
  locked: string | null;
};

/** Tài khoản đăng nhập, quyền và trạng thái của một người. Chỉ Admin mở được. */
export default function AccountPanel({
  account,
  isSelf,
  recipients,
  features,
}: {
  account: AccountDetails;
  isSelf: boolean;
  recipients: UserPickerOption[];
  features: AccountFeatureState[];
}) {
  const router = useRouter();
  const { notify } = useInteraction();
  const [pending, startTransition] = useTransition();
  const [name, setName] = useState(account.name);
  const [role, setRole] = useState(account.role);
  const [avatarUrl, setAvatarUrl] = useState(account.avatarUrl ?? "");
  const [editing, setEditing] = useState<"email" | "password" | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [recipientId, setRecipientId] = useState("");

  const handover = [
    account.openOwnedProjectCount > 0 ? `${account.openOwnedProjectCount} dự án đang chạy` : null,
    account.openAssignedTaskCount > 0 ? `${account.openAssignedTaskCount} task chưa xong` : null,
  ]
    .filter(Boolean)
    .join(" và ");

  useEffect(() => {
    if (!deleteOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !pending) setDeleteOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [deleteOpen, pending]);

  function run(action: () => Promise<AdminState>, onSuccess?: () => void) {
    startTransition(async () => {
      const result = await action();
      notify({
        message: result.error ?? result.success ?? "Đã lưu.",
        tone: result.error ? "error" : "success",
      });
      if (result.error) return;
      onSuccess?.();
      router.refresh();
    });
  }

  function submitCredential(event: FormEvent<HTMLFormElement>, action: typeof resetPassword) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    run(() => action({}, formData), () => setEditing(null));
  }

  function toggleActive() {
    if (
      account.isActive &&
      !confirm(
        `Vô hiệu hóa tài khoản ${account.name}? Người này sẽ không thể đăng nhập, nhưng toàn bộ lịch sử vẫn được giữ.`
      )
    ) {
      return;
    }
    run(() => setUserActive(account.id, !account.isActive));
  }

  function openDelete() {
    if (account.isAccount) {
      notify({
        message: "Tài khoản đang được dùng làm Account. Hãy xoá Account trong Cài đặt trước.",
        tone: "error",
      });
      return;
    }
    setRecipientId("");
    setDeleteOpen(true);
  }

  const duties = [
    { key: "hr" as const, label: "Phụ trách nhân sự", enabled: account.isHrManager },
    { key: "leave" as const, label: "Quản lý nghỉ phép", enabled: account.isLeaveManager },
  ];

  return (
    <div className="space-y-5">
      <form
        className="tf-panel space-y-4 p-5 sm:p-6"
        onSubmit={(event) => {
          event.preventDefault();
          run(() => updateUserProfile(account.id, name, role, avatarUrl));
        }}
      >
        <AvatarUploader id={account.id} displayName={name || account.name} defaultValue={avatarUrl} onChange={setAvatarUrl} />
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className="tf-label">Tên hiển thị</span>
            <input required value={name} onChange={(event) => setName(event.target.value)} className="tf-field" />
          </label>
          <label className="block">
            <span className="tf-label">Vai trò</span>
            <select value={role} disabled={isSelf} onChange={(event) => setRole(event.target.value)} className="tf-field">
              {USER_ROLES.map((key) => (
                <option key={key} value={key}>
                  {ROLE_LABELS[key]}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="flex justify-end">
          <button type="submit" disabled={pending || !name.trim()} className="tf-button-primary" aria-busy={pending}>
            <Save size={16} aria-hidden="true" />
            Lưu tài khoản
          </button>
        </div>
      </form>

      <section className="tf-panel space-y-5 p-5 sm:p-6">
        <div>
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold">Email đăng nhập</h2>
              <p className="truncate text-sm text-zinc-600">{account.email}</p>
            </div>
            {editing !== "email" && (
              <button type="button" className="tf-button-secondary shrink-0" onClick={() => setEditing("email")}>
                <Mail size={15} aria-hidden="true" />
                Đổi email
              </button>
            )}
          </div>
          {editing === "email" && (
            <form className="mt-3 space-y-3" onSubmit={(event) => submitCredential(event, changeUserEmail)}>
              <input type="hidden" name="userId" value={account.id} />
              <input
                name="email"
                type="email"
                required
                maxLength={254}
                autoFocus
                autoComplete="off"
                aria-label="Email đăng nhập mới"
                placeholder="Email đăng nhập mới"
                className="tf-field"
              />
              <p className="rounded-[8px] bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900">
                {isSelf
                  ? "Liên kết Google của tài khoản này sẽ được gỡ."
                  : `${account.name} sẽ bị đăng xuất và liên kết Google cũ được gỡ.`}
              </p>
              <CredentialButtons pending={pending} label="Đổi email" onCancel={() => setEditing(null)} />
            </form>
          )}
        </div>

        <div className="border-t border-zinc-100 pt-5">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-semibold">Mật khẩu</h2>
            {editing !== "password" && (
              <button type="button" className="tf-button-secondary shrink-0" onClick={() => setEditing("password")}>
                <KeyRound size={15} aria-hidden="true" />
                Đặt lại mật khẩu
              </button>
            )}
          </div>
          {editing === "password" && (
            <form className="mt-3 space-y-3" onSubmit={(event) => submitCredential(event, resetPassword)}>
              <input type="hidden" name="userId" value={account.id} />
              <input
                name="password"
                type="password"
                required
                minLength={MIN_PASSWORD_LENGTH}
                autoFocus
                autoComplete="new-password"
                aria-label="Mật khẩu mới"
                placeholder={`Mật khẩu mới (ít nhất ${MIN_PASSWORD_LENGTH} ký tự)`}
                className="tf-field"
              />
              <CredentialButtons pending={pending} label="Đặt lại mật khẩu" onCancel={() => setEditing(null)} />
            </form>
          )}
        </div>
      </section>

      <fieldset className="tf-panel p-5 sm:p-6" disabled={pending}>
        <legend className="sr-only">Phụ trách</legend>
        <h2 className="text-sm font-semibold">Phụ trách</h2>
        <div className="mt-3 flex flex-wrap gap-x-6 gap-y-3">
          {duties.map((duty) => (
            <label key={duty.key} className="flex items-center gap-2 text-sm text-zinc-800">
              <input
                type="checkbox"
                checked={duty.enabled}
                disabled={!account.isActive && !duty.enabled}
                onChange={(event) => {
                  const enabled = event.target.checked;
                  run(() => setUserDuty(account.id, duty.key, enabled));
                }}
                className="h-4 w-4 accent-[#a8d431]"
              />
              {duty.label}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="tf-panel p-5 sm:p-6" disabled={pending}>
        <legend className="sr-only">Tính năng</legend>
        <h2 className="text-sm font-semibold">Tính năng</h2>
        <ul className="mt-2 divide-y divide-zinc-100">
          {features.map((feature) => (
            <li key={feature.key}>
              <label className="flex items-center justify-between gap-4 py-3">
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-zinc-900">{feature.label}</span>
                  <span className="block text-sm text-zinc-600">{feature.locked ?? feature.description}</span>
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  aria-label={feature.label}
                  checked={feature.enabled}
                  disabled={Boolean(feature.locked) || (!account.isActive && !feature.enabled)}
                  onChange={(event) => {
                    const enabled = event.target.checked;
                    run(() => setUserFeature(account.id, feature.key, enabled));
                  }}
                  className="relative h-6 w-10 shrink-0 cursor-pointer appearance-none rounded-full bg-zinc-300 transition-colors before:absolute before:left-0.5 before:top-0.5 before:h-5 before:w-5 before:rounded-full before:bg-white before:shadow-sm before:transition-transform checked:bg-brand-500 checked:before:translate-x-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 disabled:cursor-not-allowed disabled:opacity-50"
                />
              </label>
            </li>
          ))}
        </ul>
      </fieldset>

      {!isSelf && (
        <section className="tf-panel flex flex-wrap items-center justify-between gap-3 p-5 sm:p-6">
          <div>
            <h2 className="text-sm font-semibold">Trạng thái</h2>
            <p className="text-sm text-zinc-600">{account.isActive ? "Đang hoạt động" : "Đã vô hiệu hóa"}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={pending} onClick={toggleActive} className="tf-button-secondary">
              {account.isActive ? <CirclePause size={15} aria-hidden="true" /> : <RotateCcw size={15} aria-hidden="true" />}
              {account.isActive ? "Vô hiệu hóa" : "Kích hoạt lại"}
            </button>
            {!account.isActive && (
              <button type="button" disabled={pending} onClick={openDelete} className="tf-button-danger">
                <Trash2 size={15} aria-hidden="true" />
                Xoá vĩnh viễn
              </button>
            )}
          </div>
        </section>
      )}

      {deleteOpen && (
        <div
          className="tf-overlay-enter fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/35 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-person-title"
          onClick={() => {
            if (!pending) setDeleteOpen(false);
          }}
        >
          <div
            className="tf-modal-enter w-full max-w-md rounded-[14px] border border-zinc-200 bg-white shadow-xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="space-y-4 p-5">
              <div>
                <h3 id="delete-person-title" className="text-base font-semibold text-zinc-900">
                  Xoá vĩnh viễn {account.name}?
                </h3>
                <p className="mt-1 text-sm leading-6 text-zinc-600">
                  Tài khoản sẽ không đăng nhập được và bị ẩn khỏi danh sách. Dự án đã đóng, task đã xong và bình luận
                  vẫn giữ tên {account.name}.
                </p>
              </div>
              {handover && (
                <div className="rounded-[8px] bg-amber-50 p-3">
                  <p className="text-sm text-amber-900">
                    Đang phụ trách <b>{handover}</b>. Chọn người nhận bàn giao:
                  </p>
                  <UserPicker
                    value={recipientId}
                    onChange={setRecipientId}
                    options={recipients}
                    placeholder="Chọn người nhận bàn giao"
                    ariaLabel="Người nhận bàn giao"
                    className="mt-2"
                  />
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2 border-t border-zinc-100 px-5 py-3">
              <button type="button" disabled={pending} onClick={() => setDeleteOpen(false)} className="tf-button-secondary">
                Huỷ
              </button>
              <button
                type="button"
                disabled={pending || Boolean(handover && !recipientId)}
                onClick={() =>
                  startTransition(async () => {
                    const result = await deleteUser(account.id, recipientId || null);
                    notify({
                      message: result.error ?? result.success ?? "Đã xoá tài khoản.",
                      tone: result.error ? "error" : "success",
                    });
                    if (!result.error) router.replace("/hr");
                  })
                }
                className="tf-button-danger"
                aria-busy={pending}
              >
                {handover ? "Bàn giao và xoá" : "Xoá tài khoản"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function CredentialButtons({ pending, label, onCancel }: { pending: boolean; label: string; onCancel: () => void }) {
  return (
    <div className="flex justify-end gap-2">
      <button type="button" className="tf-button-secondary" onClick={onCancel} disabled={pending}>
        Huỷ
      </button>
      <button type="submit" className="tf-button-primary" disabled={pending} aria-busy={pending}>
        {label}
      </button>
    </div>
  );
}
