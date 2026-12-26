"use client";
import Link from "next/link";
import type { Finance, Request } from "@/components/CostFlowPanel";
import { Alert } from "@/components/ui/Presentation";
import { ApprovedActualPaymentEditor } from "./ApprovedActualPaymentEditor";
import { VendorInvoiceEditor } from "./VendorInvoiceEditor";

/** Compatibility export; returned dossiers now open editable linked successors. */
export function RetainedPaymentEditor({ finance, source, onCreated }: { finance: Finance; source: Request; onCreated: () => void }) {
  const successor = finance.requests.find(request => request.parentId === source.id && !["DRAFT", "WITHDRAWN", "CANCELLED"].includes(request.state));
  if (successor) return <Alert tone="info" title="Đã có bản thay thế liên kết"><Link className="tf-link" href={`/projects/${encodeURIComponent(finance.project.id)}/costflow/requests/${encodeURIComponent(successor.id)}`}>Mở {successor.title}</Link></Alert>;
  if (!["RETURNED", "REJECTED"].includes(source.state)) return <Alert tone="warning" title="Hồ sơ nguồn đã đổi trạng thái">Tải lại để mở đúng bản được phép chỉnh sửa.</Alert>;
  return source.kind === "REIMBURSEMENT"
    ? <ApprovedActualPaymentEditor finance={finance} source={source} onCreated={onCreated} />
    : <VendorInvoiceEditor finance={finance} source={source} onBack={() => undefined} onCreated={onCreated} />;
}
