"use client";

import { useEffect, useRef, type RefObject } from "react";
import { formFingerprint } from "./formValues";
import { askToDiscardChanges } from "./discardPrompt";

const guards = new Map<HTMLElement, () => boolean>();
const acceptedNavigation = new WeakSet<Event>();
const acceptedAnchors = new WeakSet<HTMLAnchorElement>();

export function hasDirtyForms(within?: HTMLElement | null) {
  return [...guards].some(([form, dirty]) => form.isConnected && (!within || within.contains(form)) && dirty());
}

/** Explicit adapter for tab, dialog and programmatic navigation owners. */
export async function confirmDiscardChanges(within?: HTMLElement | null) {
  return !hasDirtyForms(within) || await askToDiscardChanges();
}

export function useDirtyGuard(formRef: RefObject<HTMLElement | null>, enabled = true, customDirty?: () => boolean) {
  const baseline = useRef<string | null>(null);
  const customDirtyRef = useRef(customDirty);
  useEffect(() => { customDirtyRef.current = customDirty; });
  // Native dialogs can keep mounted forms while their default fields change.
  // A form that has not been opened must not create an unsaved-work prompt.
  useEffect(() => {
    const form = formRef.current;
    if (form instanceof HTMLFormElement && form.closest("dialog:not([open])")) baseline.current = formFingerprint(new FormData(form));
  });
  const markClean = () => {
    if (formRef.current instanceof HTMLFormElement) baseline.current = formFingerprint(new FormData(formRef.current));
  };
  useEffect(() => {
    const form = formRef.current;
    if (!form || !enabled) return;
    baseline.current = form instanceof HTMLFormElement ? formFingerprint(new FormData(form)) : null;
    const dirty = () => !form.closest("dialog:not([open])") && (customDirtyRef.current ? customDirtyRef.current() : form instanceof HTMLFormElement && baseline.current !== formFingerprint(new FormData(form)));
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
      if (url.origin !== location.origin || url.pathname.startsWith("/api/")) return;
      if (url.href === window.location.href || (url.pathname === location.pathname && url.search === location.search && url.hash)) return;
      if (acceptedAnchors.has(anchor)) { acceptedAnchors.delete(anchor); acceptedNavigation.add(event); }
      if (acceptedNavigation.has(event) || !dirty()) return;
      event.preventDefault(); event.stopImmediatePropagation();
      void confirmDiscardChanges().then(accepted => {
        if (!accepted || !anchor.isConnected || anchor.href !== url.href) return;
        acceptedAnchors.add(anchor);
        try { anchor.click(); } finally { acceptedAnchors.delete(anchor); }
      });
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
