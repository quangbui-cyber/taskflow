import type { ComponentPropsWithRef } from "react";

export type StatusTone = "neutral" | "brand" | "success" | "warning" | "danger" | "info";

export function StatusPill({
  tone = "neutral",
  dot = false,
  className = "",
  children,
  ...props
}: ComponentPropsWithRef<"span"> & { tone?: StatusTone; dot?: boolean }) {
  return (
    <span {...props} className={`cf-status-pill cf-status-${tone} ${className}`.trim()}>
      {dot && <span className="cf-status-dot" aria-hidden="true" />}
      {children}
    </span>
  );
}
