"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { Button } from "./Button";
import { lockDocumentScroll } from "@/lib/ui/scrollLock";

export function Dialog({ open, onClose, title, description, children, footer, className, lockScroll = false, closeDisabled = false }:
  { open: boolean; onClose: () => void; title: string; description?: string;
    children: ReactNode; footer?: ReactNode; className?: string; lockScroll?: boolean; closeDisabled?: boolean }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const descriptionId = useId();
  useEffect(() => {
    if (open && lockScroll) return lockDocumentScroll();
  }, [open, lockScroll]);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      dialog.showModal();
    }
    if (!open && dialog.open) {
      dialog.close();
      openerRef.current?.focus();
      openerRef.current = null;
    }
    return () => {
      const opener = openerRef.current;
      if (dialog.open) dialog.close();
      openerRef.current = null;
      requestAnimationFrame(() => opener?.focus());
    };
  }, [open]);

  return <dialog ref={dialogRef} className={`tf-ui-dialog ${className ?? ""}`.trim()} aria-labelledby={titleId}
    aria-describedby={description ? descriptionId : undefined}
    onKeyDown={(event) => {
      if (event.key !== "Tab") return;
      const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
        "button, a[href], input, select, textarea, [tabindex]"
      )).filter((element) => element.tabIndex >= 0 && !element.matches(":disabled")
        && element.getClientRects().length > 0);
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault(); last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault(); first?.focus();
      }
    }}
    onCancel={(event) => {
      event.preventDefault();
      event.stopPropagation();
      const openDialogs = Array.from(document.querySelectorAll<HTMLDialogElement>("dialog[open]"));
      if (openDialogs.at(-1) !== event.currentTarget || closeDisabled) return;
      onClose();
    }}>
    <div className="tf-ui-dialog-header">
      <h2 id={titleId} className="tf-ui-heading">{title}</h2>
      <Button variant="ghost" size="sm" onClick={onClose} disabled={closeDisabled} autoFocus>Đóng</Button>
    </div>
    {description && <p id={descriptionId} className="tf-ui-help">{description}</p>}
    <div className="my-5">{children}</div>
    {footer && <div className="tf-ui-actions">{footer}</div>}
  </dialog>;
}
