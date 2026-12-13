"use client";

import { useState, type ReactNode } from "react";

type DisclosureState = { open: boolean; onOpenChange: (open: boolean) => void; defaultOpen?: never }
  | { open?: never; onOpenChange?: (open: boolean) => void; defaultOpen?: boolean };

export function Collapsible({ title, summary, blocking, children, disabled = false, open, defaultOpen = false, onOpenChange }: DisclosureState & {
  title: string; summary?: ReactNode; blocking?: ReactNode; children: ReactNode; disabled?: boolean;
}) {
  const [expanded, setExpanded] = useState(defaultOpen);
  return <div className="tf-ui-disclosure">
    {blocking && <div className="mb-3">{blocking}</div>}
    <details open={open ?? expanded} onToggle={event => {
      const next = event.currentTarget.open;
      if (open === undefined) setExpanded(next);
      if (next !== (open ?? expanded)) onOpenChange?.(next);
    }}>
      <summary aria-disabled={disabled || undefined} tabIndex={disabled ? -1 : undefined}
        onClick={event => { if (disabled) event.preventDefault(); }}>
        <span>{title}</span>{summary && <span className="tf-ui-disclosure-summary">{summary}</span>}
      </summary>
      <div className="pt-4">{children}</div>
    </details>
  </div>;
}
