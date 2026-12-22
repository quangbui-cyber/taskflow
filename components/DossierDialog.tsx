"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { X } from "lucide-react";

/** Khung hộp thoại dùng chung của phần Hồ sơ. Khi đang lưu thì không đóng được. */
export default function DossierDialog({
  title,
  onClose,
  pending = false,
  wide = false,
  children,
}: {
  title: string;
  onClose: () => void;
  pending?: boolean;
  wide?: boolean;
  children: ReactNode;
}) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = pending ? () => undefined : onClose;
  }, [onClose, pending]);

  useEffect(() => {
    const opener = document.activeElement;
    const panel = panelRef.current;
    const first = panel?.querySelector<HTMLElement>("[data-autofocus]") ?? panel;
    first?.focus();

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") closeRef.current();
      if (event.key !== "Tab" || !panel) return;
      const items = [...panel.querySelectorAll<HTMLElement>("a[href], button, input, select, textarea, summary")].filter(
        (item) => !item.hasAttribute("disabled") && item.offsetParent !== null
      );
      const edge = event.shiftKey ? items[0] : items.at(-1);
      if (document.activeElement === edge || (event.shiftKey && document.activeElement === panel)) {
        event.preventDefault();
        (event.shiftKey ? items.at(-1) : items[0])?.focus();
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);

  return (
    <div className="tf-overlay-enter fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-zinc-950/35 p-4 backdrop-blur-[2px] sm:p-8">
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={`tf-modal-enter my-auto w-full rounded-[18px] bg-white p-5 shadow-xl outline-none sm:p-6 ${wide ? "max-w-4xl" : "max-w-xl"}`}
      >
        <div className="mb-5 flex items-center justify-between gap-4">
          <h2 id={titleId} className="text-lg font-semibold">
            {title}
          </h2>
          <button type="button" onClick={onClose} disabled={pending} className="tf-icon-button" aria-label="Đóng">
            <X size={17} aria-hidden="true" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
