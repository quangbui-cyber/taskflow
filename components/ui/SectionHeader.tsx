import type { ReactNode } from "react";

export function SectionHeader({ title, description, actions, level = 2, id }: {
  title: string; description?: string; actions?: ReactNode; level?: 2 | 3 | 4; id?: string;
}) {
  const Heading = `h${level}` as "h2" | "h3" | "h4";
  return <header className="tf-ui-section-header">
    <div><Heading id={id} className="tf-ui-heading">{title}</Heading>{description && <p className="tf-ui-help mt-1">{description}</p>}</div>
    {actions && <div className="tf-ui-actions">{actions}</div>}
  </header>;
}
