"use client";

import { useEffect, useRef, type RefObject } from "react";
import { formFingerprint } from "./formValues";

const guards = new Map<HTMLFormElement, () => boolean>();
const acceptedNavigation = new WeakSet<Event>();
const message = "Bạn có nội dung chưa lưu. Bỏ thay đổi và tiếp tục?";

export function hasDirtyForms(within?: HTMLElement | null) {
  return [...guards].some(([form, dirty]) => form.isConnected && (!within || within.contains(form)) && dirty());
}

/** Explicit adapter for tab, dialog and programmatic navigation owners. */
export function confirmDiscardChanges(within?: HTMLElement | null) {
  return !hasDirtyForms(within) || window.confirm(message);
}

export function useDirtyGuard(formRef: RefObject<HTMLFormElement | null>, enabled = true) {
  const baseline = useRef<string | null>(null);
  const markClean = () => {
    if (formRef.current) baseline.current = formFingerprint(new FormData(formRef.current));
  };
  useEffect(() => {
    const form = formRef.current;
    if (!form || !enabled) return;
    baseline.current = formFingerprint(new FormData(form));
    const dirty = () => baseline.current !== formFingerprint(new FormData(form));
    guards.set(form, dirty);
    const unload = (event: BeforeUnloadEvent) => {
      if (!dirty()) return;
      event.preventDefault(); event.returnValue = "";
    };
    const link = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (!anchor || anchor.target === "_blank" || anchor.hasAttribute("download")) return;
      const url = new URL(anchor.href, window.location.href);
      if (url.href === window.location.href || (url.pathname === location.pathname && url.search === location.search && url.hash)) return;
      if (acceptedNavigation.has(event) || !dirty()) return;
      if (!confirmDiscardChanges()) { event.preventDefault(); event.stopImmediatePropagation(); }
      else acceptedNavigation.add(event);
    };
    window.addEventListener("beforeunload", unload);
    document.addEventListener("click", link, true);
    return () => {
      guards.delete(form);
      window.removeEventListener("beforeunload", unload);
      document.removeEventListener("click", link, true);
    };
  }, [formRef, enabled]);
  return { markClean };
}
