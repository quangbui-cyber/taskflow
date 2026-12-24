"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { setGroupMembership, setManager } from "@/app/actions/admin";
import { useInteraction } from "@/components/InteractionProvider";
import UserPicker, { type UserPickerOption } from "@/components/UserPicker";

/** Quản lý trực tiếp và phòng ban của một người; chỉ Admin sửa được. */
export default function OrganizationPanel({
  userId,
  managerId,
  managers,
  groups,
  reports,
  canEdit,
}: {
  userId: string;
  managerId: string;
  managers: UserPickerOption[];
  groups: Array<{ id: string; name: string; member: boolean }>;
  reports: string[];
  canEdit: boolean;
}) {
  const router = useRouter();
  const { notify } = useInteraction();
  const [pending, startTransition] = useTransition();
  const [manager, setManagerValue] = useState(managerId);

  function run(action: () => Promise<{ error?: string; success?: string }>, onError?: () => void) {
    startTransition(async () => {
      const result = await action();
      notify({
        message: result.error ?? result.success ?? "Đã lưu.",
        tone: result.error ? "error" : "success",
      });
      if (result.error) onError?.();
      else router.refresh();
    });
  }

  const joined = groups.filter((group) => group.member);

  return (
    <section className="tf-panel space-y-6 p-5 sm:p-6">
      <div>
        <h2 className="tf-label">Quản lý trực tiếp</h2>
        {canEdit ? (
          <UserPicker
            value={manager}
            onChange={(next) => {
              const previous = manager;
              setManagerValue(next);
              run(() => setManager(userId, next || null), () => setManagerValue(previous));
            }}
            options={managers}
            placeholder="Chưa có"
            emptyLabel="Không có"
            ariaLabel="Quản lý trực tiếp"
            disabled={pending}
            className="max-w-md"
          />
        ) : (
          <p className="text-sm text-zinc-900">
            {managers.find((option) => option.id === managerId)?.name ?? "Chưa có"}
          </p>
        )}
      </div>

      <div>
        <h2 className="tf-label">Phòng ban / Nhóm</h2>
        {canEdit && groups.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            {groups.map((group) => (
              <button
                key={group.id}
                type="button"
                disabled={pending}
                aria-pressed={group.member}
                onClick={() => run(() => setGroupMembership(userId, group.id, !group.member))}
                className={`min-h-9 rounded-full border px-3.5 text-[13px] transition-colors disabled:opacity-60 ${
                  group.member
                    ? "border-brand-400 bg-brand-100 font-semibold text-brand-800"
                    : "border-zinc-200 text-zinc-700 hover:border-brand-300"
                }`}
              >
                {group.name}
              </button>
            ))}
          </div>
        ) : (
          <p className="text-sm text-zinc-900">{joined.map((group) => group.name).join(", ") || "Chưa có"}</p>
        )}
      </div>

      <div>
        <h2 className="tf-label">Nhân sự trực tiếp</h2>
        <p className="text-sm text-zinc-900">{reports.join(", ") || "Không có"}</p>
      </div>
    </section>
  );
}
