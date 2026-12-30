"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { ChevronRight, Search } from "lucide-react";
import Avatar from "@/components/Avatar";
import RoleBadge from "@/components/RoleBadge";
import { ROLE_LABELS, USER_ROLES } from "@/lib/roles";

export type PersonRow = {
  id: string;
  name: string;
  fullName: string | null;
  email: string;
  avatarUrl: string | null;
  isActive: boolean;
  /** Chỉ gửi xuống cho Admin. */
  role: string | null;
  groups: string[];
  managerName: string | null;
  phone: string | null;
  /** Các mục hồ sơ còn trống. */
  missing: string[];
};

type Status = "active" | "missing" | "inactive";

const STATUS_FILTERS: Array<{ key: Status; label: string }> = [
  { key: "active", label: "Đang làm" },
  { key: "missing", label: "Thiếu hồ sơ" },
  { key: "inactive", label: "Đã khóa" },
];

function matchesStatus(person: PersonRow, status: Status) {
  if (status === "inactive") return !person.isActive;
  return person.isActive && (status === "active" || person.missing.length > 0);
}

export default function PeopleList({ people, showRoles }: { people: PersonRow[]; showRoles: boolean }) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<Status>("active");
  const [role, setRole] = useState("");

  const visible = useMemo(() => {
    const text = query.trim().toLocaleLowerCase("vi");
    return people.filter(
      (person) =>
        matchesStatus(person, status) &&
        (!role || person.role === role) &&
        (!text ||
          [person.name, person.fullName, person.email, person.phone, ...person.groups].some((value) =>
            value?.toLocaleLowerCase("vi").includes(text)
          ))
    );
  }, [people, query, role, status]);

  return (
    <section className="overflow-hidden rounded-[14px] border border-zinc-200 bg-white">
      <div className="flex flex-wrap items-center gap-3 border-b border-zinc-100 px-4 py-3">
        <label className="flex min-w-[200px] flex-1 items-center gap-2">
          <Search size={16} className="shrink-0 text-zinc-400" aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Tìm tên, email, số điện thoại, phòng ban"
            aria-label="Tìm nhân sự"
            className="min-w-0 flex-1 bg-transparent text-sm outline-none"
          />
        </label>
        {showRoles && (
          <select
            value={role}
            onChange={(event) => setRole(event.target.value)}
            aria-label="Lọc theo vai trò"
            className="tf-field !min-h-9 !w-auto !py-1.5 text-[13px]"
          >
            <option value="">Mọi vai trò</option>
            {USER_ROLES.map((key) => (
              <option key={key} value={key}>
                {ROLE_LABELS[key]}
              </option>
            ))}
          </select>
        )}
        <div className="tf-scroll-tabs flex max-w-full gap-0.5 overflow-x-auto rounded-[8px] bg-zinc-100 p-0.5" role="group" aria-label="Lọc theo tình trạng">
          {STATUS_FILTERS.map((filter) => {
            const selected = filter.key === status;
            return (
              <button
                key={filter.key}
                type="button"
                aria-pressed={selected}
                onClick={() => setStatus(filter.key)}
                className={`min-h-8 shrink-0 whitespace-nowrap rounded-[6px] px-2.5 text-[13px] font-medium transition-colors ${
                  selected ? "bg-white text-zinc-950 shadow-sm" : "text-zinc-600 hover:text-zinc-900"
                }`}
              >
                {filter.label}{" "}
                <span className={selected ? "text-brand-700" : "text-zinc-500"}>
                  {people.filter((person) => matchesStatus(person, filter.key)).length}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {visible.length === 0 ? (
        <p className="tf-empty">Không có nhân sự phù hợp.</p>
      ) : (
        <ul className="divide-y divide-zinc-100">
          {visible.map((person) => (
            <li key={person.id}>
              <Link
                href={`/hr/${person.id}`}
                prefetch={false}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-4 py-3 transition-colors hover:bg-zinc-50 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_20px]"
              >
                <span className="flex min-w-0 items-center gap-3">
                  <Avatar id={person.id} name={person.name} avatarUrl={person.avatarUrl} className="h-9 w-9 shrink-0 text-sm" />
                  <span className="min-w-0">
                    <span className="flex items-center gap-2">
                      <span className="truncate text-sm font-semibold text-zinc-900">{person.name}</span>
                      {person.role && person.role !== "USER" && <RoleBadge role={person.role} />}
                    </span>
                    <span className="block truncate text-xs text-zinc-500">{person.email}</span>
                  </span>
                </span>
                <span className="hidden truncate text-[13px] text-zinc-700 lg:block">
                  {person.groups.join(", ") || <span className="text-zinc-400">Chưa có phòng ban</span>}
                </span>
                <span className="hidden truncate text-[13px] text-zinc-700 lg:block">
                  {person.managerName ? `Quản lý: ${person.managerName}` : <span className="text-zinc-400">Chưa có quản lý</span>}
                </span>
                <span className="hidden truncate text-[13px] lg:block">
                  {person.missing.length > 0 ? (
                    <span className="text-amber-700" title={person.missing.join(", ")}>
                      {person.fullName ? `Thiếu: ${person.missing.join(", ")}` : "Chưa có hồ sơ"}
                    </span>
                  ) : (
                    <span className="tabular-nums text-zinc-700">{person.phone}</span>
                  )}
                </span>
                <ChevronRight size={16} className="text-zinc-400" aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
