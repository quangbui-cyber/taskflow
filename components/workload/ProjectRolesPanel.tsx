"use client";

import { useState, useTransition } from "react";
import { UserRound } from "lucide-react";
import Avatar from "@/components/Avatar";
import { saveProjectRoleAction } from "@/app/actions/workloadTimeline";
import { useInteraction } from "@/components/InteractionProvider";
import type { MemberDTO } from "@/lib/types";
import type { ProjectRoleDTO, RoleDTO } from "@/lib/workload/stageAContract";

/** W-64: mỗi vai trò dự án một người. Nơi duy nhất đổi vai trò của dự án. */
export default function ProjectRolesPanel({
  projectId,
  roles,
  initial,
  members,
  canEdit,
}: {
  projectId: string;
  roles: RoleDTO[];
  initial: ProjectRoleDTO[];
  members: MemberDTO[];
  canEdit: boolean;
}) {
  const { notify } = useInteraction();
  const [assigned, setAssigned] = useState(() => new Map(initial.map((item) => [item.roleId, item.userId])));
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const rows = initial.map((item) => ({ ...item, role: roles.find((role) => role.id === item.roleId) })).filter((item) => item.role);

  function change(roleId: string, userId: string | null, roleName: string) {
    const previous = assigned.get(roleId) ?? null;
    setError(null);
    setAssigned((current) => new Map(current).set(roleId, userId));
    startTransition(async () => {
      const result = await saveProjectRoleAction(projectId, roleId, userId);
      if (!result.ok) {
        setAssigned((current) => new Map(current).set(roleId, previous));
        setError(result.message);
        return;
      }
      const name = userId ? members.find((member) => member.userId === userId)?.user.name : null;
      notify(name ? `${roleName}: ${name}` : `Đã bỏ người giữ vai trò ${roleName}`);
    });
  }

  if (rows.length === 0) return null;

  return (
    <section className="mx-auto mt-8 w-full max-w-3xl" aria-labelledby={`project-roles-${projectId}`} aria-busy={pending}>
      <h2 id={`project-roles-${projectId}`} className="mb-3 text-sm font-semibold text-zinc-900">Vai trò</h2>
      <ul className="overflow-hidden rounded-[14px] border border-zinc-200 bg-white shadow-sm">
        {rows.map(({ roleId, role }) => {
          const userId = assigned.get(roleId) ?? null;
          const member = userId ? members.find((item) => item.userId === userId) : null;
          return (
            <li key={roleId} className="flex min-h-12 items-center gap-3 border-b border-zinc-100 px-4 py-2 last:border-b-0">
              <span className="w-28 shrink-0 truncate text-sm font-medium text-zinc-700 sm:w-36">{role!.name}</span>
              <span
                className={`relative flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-[8px] px-2 transition-colors duration-150 focus-within:ring-1 focus-within:ring-brand-300 ${
                  canEdit ? "hover:bg-zinc-50" : ""
                }`}
              >
                {member ? (
                  <Avatar id={member.userId} name={member.user.name} avatarUrl={member.user.avatarUrl} className="h-6 w-6 shrink-0 text-[10px]" />
                ) : (
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-dashed border-zinc-300 text-zinc-300" aria-hidden="true">
                    <UserRound size={12} />
                  </span>
                )}
                <span className={`min-w-0 truncate text-sm ${member ? "text-zinc-800" : "text-zinc-400"}`}>{member ? member.user.name : "Chưa gán"}</span>
                <select
                  value={userId ?? ""}
                  disabled={!canEdit || pending}
                  onChange={(event) => change(roleId, event.target.value || null, role!.name)}
                  aria-label={`Người giữ vai trò ${role!.name}`}
                  className="absolute inset-0 cursor-pointer opacity-0 disabled:cursor-default"
                >
                  <option value="">Chưa gán</option>
                  {members.map((item) => (
                    <option key={item.userId} value={item.userId}>
                      {item.user.name}
                    </option>
                  ))}
                </select>
              </span>
            </li>
          );
        })}
      </ul>
      {error && <p className="mt-2 text-xs font-medium text-red-600" role="alert">{error}</p>}
    </section>
  );
}
