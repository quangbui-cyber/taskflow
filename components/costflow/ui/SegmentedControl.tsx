"use client";

export type SegmentedItem<T extends string> = {
  id: T;
  label: string;
  count?: number;
  urgent?: boolean;
  badge?: string;
};

type SegmentedControlProps<T extends string> = {
  label: string;
  items: SegmentedItem<T>[];
  value: T;
  onChange: (id: T) => void;
  className?: string;
};

export function SegmentedControl<T extends string>({
  label,
  items,
  value,
  onChange,
  className = "",
}: SegmentedControlProps<T>) {
  return (
    <div
      role="tablist"
      aria-label={label}
      className={`cf-segmented ${className}`.trim()}
    >
      {items.map(item => {
        const active = item.id === value;
        const showUrgent = Boolean(item.urgent && typeof item.count === "number" && item.count > 0);
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(item.id)}
            className={`cf-segmented-btn ${active ? "is-active" : ""}`}
          >
            <span>{item.label}</span>
            {typeof item.count === "number" && item.count > 0 && (
              <span
                className={`inline-flex min-w-5 items-center justify-center rounded-full px-1.5 py-0.5 text-xs font-semibold tabular-nums ${
                  showUrgent
                    ? "bg-[var(--cf-warning-bg)] text-[var(--cf-warning-text)]"
                    : "bg-[var(--cf-surface-subtle)] text-[var(--cf-ink-secondary)]"
                }`}
              >
                {item.count}
              </span>
            )}
            {item.badge && (
              <span className="inline-flex items-center rounded-full bg-[var(--cf-success-bg)] px-2 py-0.5 text-xs font-semibold text-[var(--cf-success-text)]">
                {item.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
