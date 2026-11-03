import { Badge } from "@/components/ui/Presentation";

export type CostFlowIssue = { id: string; title: string; description: string; action: { label: string; href: string } };

/** Project readiness is distinct from the actor's assigned personal-work count. */
export default function CostFlowActionBanner({ issues }: { issues: CostFlowIssue[] }) {
  if (!issues.length) return null;
  return <section className="tf-costflow-issues mt-5" aria-label="Cần xử lý cho dự án">
    <h3 className="text-sm font-semibold">Cần xử lý cho dự án <Badge tone="warning">{issues.length}</Badge></h3>
    <ul className="mt-2 space-y-3">{issues.map(issue => <li key={issue.id}>
      <div><p className="text-sm font-semibold">{issue.title}</p><p className="tf-ui-help mt-1">{issue.description}</p></div>
      <a className="tf-link" href={issue.action.href}>{issue.action.label}</a>
    </li>)}</ul>
  </section>;
}
