"use client";

import { useId, useLayoutEffect, useRef, useState } from "react";

export function TermHint({ label, explanation, disabled = false }: { label: string; explanation: string; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLSpanElement>(null);
  const tip = useRef<HTMLSpanElement>(null);
  const pointerFocus = useRef(false);
  useLayoutEffect(() => {
    if (!open) return;
    const position = () => {
      if (!tip.current || !root.current) return;
      const anchor = root.current.getBoundingClientRect();
      const width = tip.current.getBoundingClientRect().width;
      const height = tip.current.getBoundingClientRect().height;
      tip.current.style.left = `${Math.max(8, Math.min(anchor.left, innerWidth - width - 8)) - anchor.left}px`;
      const below = innerHeight - anchor.bottom >= height + 16;
      tip.current.style.top = below ? "calc(100% + 8px)" : "auto";
      tip.current.style.bottom = below ? "auto" : "calc(100% + 8px)";
    };
    position();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => { window.removeEventListener("resize", position); window.removeEventListener("scroll", position, true); };
  }, [open]);
  return <span className="tf-ui-term-hint" ref={root}
    onPointerEnter={event => { if (event.pointerType !== "touch" && !disabled) setOpen(true); }}
    onPointerLeave={() => { if (!root.current?.contains(document.activeElement)) setOpen(false); }}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) { pointerFocus.current = false; setOpen(false); } }}>
    <button type="button" disabled={disabled} aria-label={`Giải thích: ${label}`} aria-describedby={open ? id : undefined}
      onPointerDown={() => { pointerFocus.current = true; }}
      onFocus={() => { if (!pointerFocus.current) setOpen(true); }}
      onClick={() => setOpen(value => !value)}
      onKeyDown={event => { if (event.key === "Escape" && open) { event.preventDefault(); event.stopPropagation(); setOpen(false); } }}>?</button>
    {open && <span ref={tip} id={id} role="tooltip" className="tf-ui-term-tip">{explanation}</span>}
  </span>;
}
