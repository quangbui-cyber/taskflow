"use client";

import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check } from "lucide-react";

export type GanttCellOption = { value: string; label: string; leading?: ReactNode };

const ROW_H = 34;
const MAX_H = 264;

/** Ô bấm để đổi nhanh ngay trên dòng Gantt (người phụ trách, trạng thái). */
export default function GanttCellMenu({ label, title, value, options, onSelect, disabled, minWidth, className, children }: {
  label: string; title: string; value: string; options: GanttCellOption[]; onSelect: (value: string) => void;
  disabled?: boolean; minWidth: number; className: string; children: ReactNode;
}) {
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const open = position !== null;

  useEffect(() => {
    if (!open) return;
    const menu = menuRef.current;
    (menu?.querySelector<HTMLElement>('[aria-selected="true"]') ?? menu?.querySelector<HTMLElement>("button"))?.focus({ preventScroll: true });
    const closeOutside = (event: Event) => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !buttonRef.current?.contains(target)) setPosition(null);
    };
    const close = () => setPosition(null);
    document.addEventListener("pointerdown", closeOutside, true);
    window.addEventListener("scroll", closeOutside, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", closeOutside, true);
      window.removeEventListener("scroll", closeOutside, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  function toggle() {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (open || !rect) { setPosition(null); return; }
    const height = Math.min(MAX_H, options.length * ROW_H + 10);
    const above = window.innerHeight - rect.bottom < height + 12 && rect.top > height + 12;
    setPosition({
      top: Math.max(8, above ? rect.top - height - 6 : Math.min(window.innerHeight - height - 8, rect.bottom + 6)),
      left: Math.max(8, Math.min(rect.left, window.innerWidth - minWidth - 8)),
    });
  }

  function dismiss() {
    setPosition(null);
    buttonRef.current?.focus({ preventScroll: true });
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      dismiss();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>("button")];
    const index = items.indexOf(document.activeElement as HTMLElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
      : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  }

  return (
    <>
      <button ref={buttonRef} type="button" disabled={disabled} aria-haspopup="listbox" aria-expanded={open} aria-label={label} title={title}
        onClick={toggle}
        className={`${className} rounded-[6px] text-left transition-colors enabled:hover:bg-zinc-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand-400 disabled:opacity-60 ${
          open ? "bg-zinc-100 ring-1 ring-brand-300" : ""}`}>
        {children}
      </button>
      {position && createPortal(
        <div ref={menuRef} role="listbox" aria-label={label} data-floating-layer onKeyDown={onKeyDown}
          style={{ ...position, minWidth, maxHeight: MAX_H }}
          className="tf-popover-enter fixed z-[90] overflow-y-auto rounded-[12px] border border-zinc-200 bg-white p-1 shadow-xl shadow-zinc-900/10">
          {options.map((option) => {
            const selected = option.value === value;
            return (
              <button key={option.value || "empty"} type="button" role="option" aria-selected={selected}
                onClick={() => { dismiss(); if (!selected) onSelect(option.value); }}
                className={`flex w-full items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-[13px] transition-colors focus:outline-none ${
                  selected ? "bg-brand-50 font-medium text-zinc-950" : "text-zinc-700 hover:bg-zinc-50 focus:bg-zinc-100"}`}>
                {option.leading}
                <span className="min-w-0 flex-1 truncate">{option.label}</span>
                {selected && <Check size={14} className="shrink-0 text-brand-800" aria-hidden="true" />}
              </button>
            );
          })}
        </div>,
        document.body,
      )}
    </>
  );
}
