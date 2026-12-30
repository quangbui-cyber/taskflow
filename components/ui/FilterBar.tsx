"use client";

import type { ReactNode } from "react";
import { Button } from "./Button";

export function FilterBar({ label, children, onReset, hasFilters = false }: {
  label: string; children: ReactNode; onReset?: () => void; hasFilters?: boolean;
}) {
  return <div role="group" aria-label={label} className="tf-ui-filter-bar">
    {children}{onReset && <Button variant="ghost" onClick={onReset} disabled={!hasFilters}>Xóa bộ lọc</Button>}
  </div>;
}
