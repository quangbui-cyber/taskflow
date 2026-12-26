"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";

type ToastTone = "success" | "error" | "info";

type ToastItem = {
  id: string;
  tone: ToastTone;
  title: string;
  description?: string;
};

type ToastContextValue = {
  success: (title: string, description?: string) => void;
  error: (title: string, description?: string) => void;
  info: (title: string, description?: string) => void;
  dismiss: (id: string) => void;
};

const CostFlowToastContext = createContext<ToastContextValue | null>(null);

const TONE_ICONS: Record<ToastTone, typeof CheckCircle2> = {
  success: CheckCircle2,
  error: AlertCircle,
  info: Info,
};

const TONE_ICON_COLORS: Record<ToastTone, string> = {
  success: "text-[#047857]",
  error: "text-[#b91c1c]",
  info: "text-[#1d4ed8]",
};

export function CostFlowToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: string) => {
    setToasts(prev => prev.filter(item => item.id !== id));
  }, []);

  const push = useCallback((tone: ToastTone, title: string, description?: string) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts(prev => [...prev.slice(-3), { id, tone, title, description }]);
    if (tone !== "error") {
      setTimeout(() => {
        setToasts(prev => prev.filter(item => item.id !== id));
      }, 4500);
    }
  }, []);

  useEffect(() => {
    if (toasts.length === 0) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setToasts([]);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toasts.length]);

  const value = useMemo<ToastContextValue>(
    () => ({
      success: (title, description) => push("success", title, description),
      error: (title, description) => push("error", title, description),
      info: (title, description) => push("info", title, description),
      dismiss,
    }),
    [push, dismiss],
  );

  return (
    <CostFlowToastContext.Provider value={value}>
      {children}
      {toasts.length > 0 && (
        <div
          className="cf-toast-region"
          role="region"
          aria-label="Thông báo thao tác"
          aria-live="polite"
        >
          {toasts.map(item => {
            const Icon = TONE_ICONS[item.tone];
            return (
              <div
                key={item.id}
                role={item.tone === "error" ? "alert" : "status"}
                className={`cf-toast-item is-${item.tone}`}
              >
                <Icon
                  size={18}
                  className={`mt-0.5 shrink-0 ${TONE_ICON_COLORS[item.tone]}`}
                  aria-hidden="true"
                />
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-[var(--cf-ink)]">{item.title}</p>
                  {item.description && (
                    <p className="mt-0.5 text-xs text-[var(--cf-ink-secondary)]">{item.description}</p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => dismiss(item.id)}
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--cf-ink-muted)] hover:bg-[var(--cf-surface-subtle)] hover:text-[var(--cf-ink)]"
                  aria-label="Đóng thông báo"
                >
                  <X size={15} aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </CostFlowToastContext.Provider>
  );
}

export function useCostFlowToast(): ToastContextValue | null {
  return useContext(CostFlowToastContext);
}
