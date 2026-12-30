import type { ReactNode } from "react";

type SectionCardProps = {
  title: string;
  subtitle?: string;
  badge?: ReactNode;
  action?: ReactNode;
  noPadding?: boolean;
  className?: string;
  children: ReactNode;
};

export function SectionCard({
  title,
  subtitle,
  badge,
  action,
  noPadding = false,
  className = "",
  children,
}: SectionCardProps) {
  return (
    <section className={`cf-section-card ${className}`.trim()}>
      <header className="cf-section-card-head">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="cf-section-card-title">{title}</h2>
            {badge}
          </div>
          {subtitle && <p className="cf-section-card-subtitle">{subtitle}</p>}
        </div>
        {action && <div className="flex flex-wrap items-center gap-2 shrink-0">{action}</div>}
      </header>
      <div className={noPadding ? undefined : "cf-section-card-body"}>{children}</div>
    </section>
  );
}
