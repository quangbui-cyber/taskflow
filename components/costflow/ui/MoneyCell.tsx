import { displayMoney } from "@/lib/costflow/money";

type MoneyCellProps = {
  value: string | null | undefined;
  fallback?: string;
  basis?: "NET" | "GROSS" | "VAT";
  emphasis?: "default" | "positive" | "warning" | "danger";
  subtext?: string;
  size?: "sm" | "md" | "lg";
  className?: string;
};

const EMPHASIS_CLASS: Record<NonNullable<MoneyCellProps["emphasis"]>, string> = {
  default: "text-[var(--cf-ink)]",
  positive: "text-[var(--cf-success-text)]",
  warning: "text-[var(--cf-warning-text)]",
  danger: "text-[var(--cf-danger-text)]",
};

const SIZE_CLASS: Record<NonNullable<MoneyCellProps["size"]>, string> = {
  sm: "text-xs font-semibold",
  md: "text-sm font-semibold",
  lg: "text-base font-bold",
};

export function MoneyCell({
  value,
  fallback = "—",
  basis,
  emphasis = "default",
  subtext,
  size = "md",
  className = "",
}: MoneyCellProps) {
  let formatted = fallback;
  if (value !== null && value !== undefined && value !== "") {
    try {
      formatted = displayMoney(value);
    } catch {
      formatted = value;
    }
  }

  return (
    <span className={`cf-money-cell ${className}`.trim()}>
      <span className="inline-flex items-center gap-1.5">
        <span className={`${SIZE_CLASS[size]} ${EMPHASIS_CLASS[emphasis]}`}>{formatted}</span>
        {basis && <span className="cf-basis-tag">{basis}</span>}
      </span>
      {subtext && <span className="text-xs font-normal text-[var(--cf-ink-muted)]">{subtext}</span>}
    </span>
  );
}
