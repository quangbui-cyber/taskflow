"use client";

import { useState, useTransition, type FormEvent } from "react";
import { ArrowDown, ArrowUp, Plus } from "lucide-react";
import { listRolesAction, saveRoleAction } from "@/app/actions/workloadTimeline";
import { useInteraction } from "@/components/InteractionProvider";
import type { RoleDTO, RoleInput } from "@/lib/workload/stageAContract";

/** W-64: danh mục vai trò toàn công ty (AM, Pháp chế, Kế toán...). Admin thêm, đổi tên, sắp xếp, tắt. */
export default function RoleCatalogManager({ initial }: { initial: RoleDTO[] }) {
  const { notify } = useInteraction();
  const [roles, setRoles] = useState(initial);
  const [names, setNames] = useState<Record<string, string>>({});
  const [newName, setNewName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function run(input: RoleInput, done?: string) {
    setError(null);
    startTransition(async () => {
      const result = await saveRoleAction(input);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      const list = await listRolesAction();
      if (list.ok) setRoles(list.data);
      setNames((current) => {
        const next = { ...current };
        if (input.id) delete next[input.id];
        return next;
      });
      if (done) notify(done);
    });
  }

  function add(event: FormEvent) {
    event.preventDefault();
    const name = newName.trim();
    if (!name) return;
    setNewName("");
    run({ name }, `Đã thêm vai trò "${name}"`);
  }

  function rename(role: RoleDTO) {
    const name = (names[role.id] ?? role.name).trim();
    if (!name || name === role.name) {
      setNames((current) => {
        const next = { ...current };
        delete next[role.id];
        return next;
      });
      return;
    }
    run({ id: role.id, name }, "Đã đổi tên vai trò");
  }

  return (
    <section className="max-w-xl space-y-3" aria-labelledby="role-catalog-title" aria-busy={pending}>
      <h2 id="role-catalog-title" className="text-base font-semibold text-zinc-900">Vai trò dự án</h2>
      <ul className="overflow-hidden rounded-[14px] border border-zinc-200 bg-white shadow-sm">
        {roles.map((role, index) => (
          <li key={role.id} className="flex items-center gap-2 border-b border-zinc-100 px-3 py-1.5 last:border-b-0">
            <span className="w-5 shrink-0 text-right text-xs tabular-nums text-zinc-400">{index + 1}</span>
            <input
              value={names[role.id] ?? role.name}
              onChange={(event) => setNames((current) => ({ ...current, [role.id]: event.target.value }))}
              onBlur={() => rename(role)}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
                if (event.key === "Escape") {
                  setNames((current) => {
                    const next = { ...current };
                    delete next[role.id];
                    return next;
                  });
                }
              }}
              aria-label={`Tên vai trò ${role.name}`}
              className={`min-h-9 min-w-0 flex-1 rounded-[7px] bg-transparent px-2 text-sm outline-none transition-colors duration-150 hover:bg-zinc-50 focus:bg-white focus:ring-1 focus:ring-brand-300 ${
                role.active ? "text-zinc-800" : "text-zinc-400 line-through"
              }`}
            />
            <button
              type="button"
              disabled={pending || index === 0}
              onClick={() => run({ id: role.id, name: role.name, sortOrder: index })}
              className="tf-icon-button !h-8 !min-h-8 !w-8 disabled:opacity-30"
              aria-label={`Đưa ${role.name} lên`}
            >
              <ArrowUp size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              disabled={pending || index === roles.length - 1}
              onClick={() => run({ id: role.id, name: role.name, sortOrder: index + 2 })}
              className="tf-icon-button !h-8 !min-h-8 !w-8 disabled:opacity-30"
              aria-label={`Đưa ${role.name} xuống`}
            >
              <ArrowDown size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() => run({ id: role.id, name: role.name, active: !role.active }, role.active ? `Đã tắt "${role.name}"` : `Đã bật "${role.name}"`)}
              className={`w-12 shrink-0 rounded-[7px] px-2 py-1 text-xs font-medium transition-colors duration-150 ${
                role.active ? "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900" : "text-brand-700 hover:bg-brand-50"
              }`}
            >
              {role.active ? "Tắt" : "Bật"}
            </button>
          </li>
        ))}
        <li>
          <form onSubmit={add} className="flex items-center gap-2 px-3 py-1.5">
            <Plus size={16} className="ml-1 shrink-0 text-zinc-300" aria-hidden="true" />
            <input
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              placeholder="Thêm vai trò"
              aria-label="Thêm vai trò"
              disabled={pending}
              className="min-h-9 min-w-0 flex-1 bg-transparent px-2 text-sm text-zinc-800 outline-none placeholder:text-zinc-400"
            />
            {newName.trim() && (
              <button type="submit" disabled={pending} className="tf-button-primary !min-h-8 !px-3 !py-1 text-xs">
                Thêm
              </button>
            )}
          </form>
        </li>
      </ul>
      {error && <p className="text-xs font-medium text-red-600" role="alert">{error}</p>}
    </section>
  );
}
