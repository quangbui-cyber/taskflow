"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { X } from "lucide-react";

export default function BalanceDialog({
  title, onClose, children,
}: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    const trigger = document.activeElement;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      className="m-auto max-h-[min(90dvh,850px)] w-[calc(100%-1.5rem)] max-w-[660px] rounded-[14px] border border-zinc-200 bg-white shadow-xl backdrop:bg-zinc-950/35"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
    >
      <header className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-zinc-100 bg-white px-4 py-3 sm:px-6">
        <h3 id={titleId} className="text-base font-semibold text-zinc-950">{title}</h3>
        <button type="button" className="tf-icon-button" onClick={onClose} aria-label="Đóng"><X size={17} aria-hidden="true" /></button>
      </header>
      <div className="p-4 sm:p-6">{children}</div>
    </dialog>
  );
}
