"use client";

import { useEffect, useId, type ReactNode } from "react";
import { X } from "lucide-react";

type DrawerProps = {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  size?: "md" | "lg" | "xl";
  footer?: ReactNode;
  children: ReactNode;
};

export function Drawer({
  open,
  onClose,
  title,
  description,
  size = "md",
  footer,
  children,
}: DrawerProps) {
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="cf-drawer-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        className={`cf-drawer-panel size-${size}`}
      >
        <div className="cf-drawer-header">
          <div className="min-w-0">
            <h2 id={titleId} className="text-base font-bold text-[var(--cf-ink)]">
              {title}
            </h2>
            {description && (
              <p id={descriptionId} className="mt-1 text-xs leading-relaxed text-[var(--cf-ink-secondary)]">
                {description}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng bảng"
            className="inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-[8px] border border-[var(--cf-border)] bg-[var(--cf-surface)] text-[var(--cf-ink-secondary)] hover:bg-[var(--cf-surface-subtle)] hover:text-[var(--cf-ink)]"
            autoFocus
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="cf-drawer-body">{children}</div>

        {footer && <div className="cf-drawer-footer">{footer}</div>}
      </div>
    </div>
  );
}
