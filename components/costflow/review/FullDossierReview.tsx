"use client";
import { useRouter } from "next/navigation";
import { RequestInspectionModal } from "@/components/ApprovalRequestsPanel";
import type { Finance } from "@/components/CostFlowPanel";
import { ordinaryApprovalSteps } from "@/lib/costflow/approvalChain";

export function FullDossierReview({ finance, requestId, user }: { finance: Finance; requestId: string; user: { id: string; role: string } }) {
  const router = useRouter();
  const request = finance.requests.find(item => item.id === requestId);
  if (!request) return <p role="status">Hồ sơ đã thay đổi. Quay lại danh sách để tải trạng thái mới.</p>;
  const steps = ordinaryApprovalSteps({ directManagerId: finance.users.find(person => person.id === request.creatorId)?.managerId,
    accountantId: finance.data.config.accountantId, ceoId: finance.data.config.ceoId });
  return <RequestInspectionModal fullPage open onClose={() => router.back()} finance={finance} request={request} user={user}
    usersMap={new Map(finance.users.map(person => [person.id, person.name]))} projectedSteps={steps} />;
}
