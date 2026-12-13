"use client";

import type { ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Alert, Badge, EmptyState, Panel } from "@/components/ui/Presentation";
import { Collapsible } from "@/components/ui/Collapsible";
import { SectionHeader } from "@/components/ui/SectionHeader";
import type { PersonalWork, PersonalWorkItem } from "@/lib/costflow/types";

const labels = { BLOCKING: "Cần xử lý", RETURNED: "Cần bổ sung", NEW: "Việc mới", WAITING: "Đang chờ người khác" };
function WorkRows({ items }: { items: PersonalWorkItem[] }) {
  return <ul className="tf-personal-work-rows">{items.map(item => <li key={item.id}>
    <div><p className="font-semibold">{item.title}</p><p className="tf-ui-help mt-1">{item.reason}</p></div>
    <a className="tf-link" href={item.action.href}>{item.action.label}</a>
  </li>)}</ul>;
}

export default function PersonalWorkList({ work, waiting = false, children, empty }: {
  work?: PersonalWork; waiting?: boolean; children?: ReactNode;
  empty?: { title: string; description: string; action?: { label: string; href: string; primary?: boolean } };
}) {
  if (!work) return waiting ? null : <Panel><Alert tone="warning" title="Chưa tải được danh sách việc cá nhân">Chưa thể xác định công việc và số lượng trong phạm vi của bạn.</Alert><Button variant="secondary" onClick={() => window.location.reload()}>Tải lại danh sách</Button></Panel>;
  if (waiting) return work.waitingCount > 0 ? <Collapsible title="Đang chờ người khác" summary={<Badge>{work.waitingCount} hồ sơ</Badge>}>
    <WorkRows items={work.items.filter(item => item.group === "WAITING")} />
  </Collapsible> : null;
  return <Panel className="tf-personal-work">
    <SectionHeader title="Việc cần làm của tôi" description="Theo người được phân công và trạng thái hiện tại của từng hồ sơ."
      actions={<Badge tone={work.actionableCount ? "info" : "neutral"}>{work.actionableCount} việc</Badge>} />
    {children}
    {(["BLOCKING", "RETURNED", "NEW"] as const).map(group => {
      const items = work.items.filter(item => item.group === group);
      return items.length > 0 ? <section key={group} className="mt-5" aria-label={labels[group]}>
        <h3 className="mb-2 text-sm font-semibold">{labels[group]} <Badge tone={group === "NEW" ? "info" : "warning"}>{items.length}</Badge></h3>
        <WorkRows items={items} />
      </section> : null;
    })}
    {!work.actionableCount && <EmptyState title={empty?.title ?? "Chưa có việc đến lượt bạn"}
      description={empty?.description ?? "Bạn vẫn có thể xem IC và hồ sơ tài chính trong phạm vi được phép."}
      action={empty?.action && <a className={empty.action.primary ? "tf-button-primary" : "tf-button-secondary"} href={empty.action.href}>{empty.action.label}</a>} />}
  </Panel>;
}
