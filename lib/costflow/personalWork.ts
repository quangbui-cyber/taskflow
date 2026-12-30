import type { Prisma } from "@prisma/client";
import type { PersonalWork, PersonalWorkItem } from "./types";
import { costFlowRoleLabel } from "./terminology";
import { ordinaryApprovalSteps } from "./approvalChain";
import { authorizeSettlementCash } from "./paymentSettlement";

export type PersonalWorkRequest = {
  id: string; projectId: string | null; kind: string; title: string; state: string;
  creatorId: string; cashAssigneeId: string; currentStep: number; steps: unknown;
  signingEvidenceState?: string | null; editHref?: string;
};
export type PersonalWorkInput = {
  projectId: string; actor: { id: string; role: string }; fullAccess: boolean; ownerId?: string;
  closed: boolean; requests: PersonalWorkRequest[]; readerIds?: string[];
  users: { id: string; managerId: string | null; name?: string }[];
  config: { accountantId: string; ceoId: string };
  pendingCashRequestIds?: string[]; settlementCashPending?: boolean; canManageSettlementCash?: boolean;
  ac?: { state: string; totalLines: number; canDecide: boolean; canReview: boolean; ddConfigured: boolean; requestId?: string } | null;
  closeDecisions?: { id: string; action: string; canDecide: boolean }[];
  liquidation?: { canManage: boolean; hasSigned: boolean };
};

export function personalWorkRequestScope(projectId: string, actorId: string, fullAccess: boolean, readerIds: string[]): Prisma.WorkflowRequestWhereInput {
  return { projectId, module: "COSTFLOW", ...(!fullAccess ? { OR: [
    { creatorId: actorId }, { cashAssigneeId: actorId }, { id: { in: readerIds } },
    { steps: { array_contains: [{ assigneeId: actorId }] } },
  ] } : {}) };
}

/** Candidate hint only; CASH revalidates signing, assignment, versions and source allocations. */
export function pendingNormalizedCashRequestIds(projectId: string, requests: {
  id: string; projectId: string | null; kind: string; state: string; payload: unknown;
  paymentRecipients: { recipientKey: string; totalAmount: string }[];
  paymentLines: { id: string; recipientKey: string }[];
}[], cash: {
  projectId: string; requestId: string; recipientKey: string;
  normalizedAllocations: { requestLineId: string; amount: string; direction: string }[];
}[]): string[] {
  const vnd = (value: unknown) => typeof value === "string" && /^\d+$/.test(value) ? BigInt(value) : null;
  return requests.filter(request => request.projectId === projectId && request.state === "APPROVED"
    && ["ADVANCE", "VENDOR_PAYMENT", "REIMBURSEMENT"].includes(request.kind)).filter(request => {
    const payload = request.payload && typeof request.payload === "object" ? request.payload as Record<string, unknown> : {};
    const direction = request.kind === "REIMBURSEMENT" && (vnd(payload.refund) ?? BigInt(0)) > BigInt(0) ? "IN" : "OUT";
    if (request.kind === "REIMBURSEMENT") {
      try { authorizeSettlementCash({ direction, amount: "1", refundDue: String(payload.refund ?? "0"), additionalDue: String(payload.additional ?? "0"), ordinaryApproved: true }); }
      catch { return false; }
    }
    return request.paymentRecipients.some(recipient => {
      const target = vnd(recipient.totalAmount);
      if (target === null || target <= BigInt(0)) return false;
      const lines = new Set(request.paymentLines.filter(line => line.recipientKey === recipient.recipientKey).map(line => line.id));
      if (!lines.size) return false;
      const records = cash.filter(row => row.projectId === projectId && row.requestId === request.id && row.recipientKey === recipient.recipientKey);
      // Unallocated historical money makes remaining authority uncertain; never
      // turn it into an ordinary payment hint by treating it as zero paid.
      if (records.some(row => !row.normalizedAllocations.length)) return false;
      const allocations = records.flatMap(row => row.normalizedAllocations).filter(allocation => allocation.direction === direction && lines.has(allocation.requestLineId));
      if (allocations.some(allocation => vnd(allocation.amount) === null)) return false;
      const paid = allocations.reduce((sum, allocation) => sum + vnd(allocation.amount)!, BigInt(0));
      return paid < target;
    });
  }).map(request => request.id);
}

function approvalSteps(value: unknown): ({ role: string; assigneeId: string } | null)[] {
  // Never shift currentStep by removing a malformed historical position.
  return Array.isArray(value) ? value.map(step =>
    step && typeof step === "object" && typeof step.role === "string" && typeof step.assigneeId === "string"
      ? { role: step.role, assigneeId: step.assigneeId } : null) : [];
}

export function derivePersonalWork(input: PersonalWorkInput): PersonalWork {
  const { actor } = input;
  const base = `/projects/${encodeURIComponent(input.projectId)}/costflow`;
  const dossier = (id: string) => `${base}?tab=approvals#request-${encodeURIComponent(id)}`;
  const users = new Map(input.users.map(user => [user.id, user]));
  const configuredByMe = input.fullAccess && (actor.role === "ADMIN" || input.ownerId === actor.id);
  // Apply the same read scope defensively before any counts or derived work.
  const requests = input.requests.filter(request => request.projectId === input.projectId && (
    input.fullAccess || request.creatorId === actor.id || request.cashAssigneeId === actor.id
      || input.readerIds?.includes(request.id) || approvalSteps(request.steps).some(step => step?.assigneeId === actor.id)
  ));
  const items = new Map<string, PersonalWorkItem>();
  const add = (kind: PersonalWorkItem["kind"], id: string, group: PersonalWorkItem["group"], title: string, reason: string, href: string, label = "Xem hồ sơ") => {
    items.set(`${kind}:${id}`, { id: `${kind}:${id}`, kind, group, title, reason, action: { label, href } });
  };
  for (const request of requests) {
    const steps = approvalSteps(request.steps);
    const current = steps[request.currentStep];
    const mine = request.creatorId === actor.id;
    if (input.closed && ["DRAFT", "RETURNED", "SUBMITTED"].includes(request.state)) {
      if (mine || current?.assigneeId === actor.id) add("WAITING", request.id, "WAITING", request.title, "Tài chính dự án đã đóng; cần mở lại trước khi xử lý hồ sơ.", dossier(request.id));
      continue;
    }
    // The AC sheet's own capability/state projection is authoritative.
    if (request.kind === "ACTUAL_COST_APPROVAL") continue;
    if (request.state === "SUBMITTED") {
      if (current?.assigneeId === actor.id) add(request.kind === "SETTLEMENT" ? "SETTLEMENT_DECISION" : "DECISION", request.id, "NEW", request.title,
        `Đến bước ${costFlowRoleLabel(current.role)} được phân công cho bạn.`, dossier(request.id), "Xử lý hồ sơ");
      else if (mine || request.cashAssigneeId === actor.id || steps.slice(0, request.currentStep).some(step => step?.assigneeId === actor.id)) {
        const holder = current ? users.get(current.assigneeId)?.name : undefined;
        add("WAITING", request.id, "WAITING", request.title,
          current ? `Đang chờ ${holder ? `${holder} · ` : ""}${costFlowRoleLabel(current.role)} xử lý bước hiện tại.` : "Chưa xác định được người xử lý bước hiện tại; cần kiểm tra lại phân công.", dossier(request.id));
      }
    } else if (request.state === "RETURNED" && mine) {
      add("RETURNED", request.id, "RETURNED", request.title, "Hồ sơ của bạn được trả lại; xem yêu cầu bổ sung trước khi trình lại.", dossier(request.id), "Xem hồ sơ cần sửa");
    } else if (request.state === "DRAFT") {
      const missing = input.fullAccess && ["IC", "ADVANCE", "VENDOR_PAYMENT", "REIMBURSEMENT", "SETTLEMENT"].includes(request.kind)
        ? ordinaryApprovalSteps({ directManagerId: users.get(request.creatorId)?.managerId, accountantId: input.config.accountantId, ceoId: input.config.ceoId })
          .filter(step => !step.assigneeId || !users.has(step.assigneeId)).map(step => step.role) : [];
      if (missing.length && configuredByMe) {
        const href = actor.role === "ADMIN" ? missing.includes("MANAGER") ? "/admin?tab=users" : `${base}?tab=settings` : dossier(request.id);
        add("SETUP", request.id, "BLOCKING", request.title, `Chưa có phân công đang hoạt động: ${missing.map(costFlowRoleLabel).join(", ")}.`, href,
          actor.role === "ADMIN" ? "Bổ sung phân công" : "Xem hồ sơ và liên hệ Admin");
      } else if (mine) {
        const safeEditHref = request.editHref?.startsWith(`${base}/`) || request.editHref?.startsWith(`${base}?`) ? request.editHref : undefined;
        add("DRAFT", request.id, missing.length ? "BLOCKING" : "NEW", request.title,
          missing.length ? `Cần Admin bổ sung ${missing.map(costFlowRoleLabel).join(", ")} trước khi gửi.` : "Bạn là người lập; bản nháp này chưa gửi duyệt.", safeEditHref ?? dossier(request.id), "Xem bản nháp");
      }
    }
    if (!input.closed && request.state === "APPROVED" && request.cashAssigneeId === actor.id
      && ["ACCOUNT", "ADMIN"].includes(actor.role) && ["ADVANCE", "VENDOR_PAYMENT", "REIMBURSEMENT"].includes(request.kind)
      && ["DIGITAL_CONFIRMED", "PHYSICAL_CONFIRMED"].includes(request.signingEvidenceState ?? "") && input.pendingCashRequestIds?.includes(request.id)) {
      add("CASH", request.id, "NEW", request.title, "Hồ sơ đã duyệt và có bằng chứng ký; bạn được giao kiểm tra, ghi nhận phần tiền còn lại.", dossier(request.id), "Kiểm tra và xác nhận tiền");
    }
  }
  if (input.fullAccess) {
    const ac = input.ac;
    if (!input.closed && ac) {
      if (!ac.ddConfigured && ac.totalLines > 0 && configuredByMe) add("SETUP", "ac-dd", "BLOCKING", "Phân công người duyệt AC", "Bảng AC đã có chi phí nhưng chưa có người duyệt AC (DD) đang hoạt động.", actor.role === "ADMIN" ? "/workflow?tab=templates" : `${base}?tab=expense`, actor.role === "ADMIN" ? "Bổ sung người duyệt" : "Xem Bảng AC và liên hệ Admin");
      if (ac.state === "SUBMITTED" && ac.canDecide) add("AC_REVIEW", ac.requestId ?? "sheet", "NEW", "Bảng AC chờ bạn xử lý", "Bảng AC đã gửi và quyền duyệt AC hiện tại thuộc bạn.", `${base}?tab=expense`, "Xem Bảng AC");
      else if (ac.canReview && ac.totalLines > 0 && ["DRAFT", "RETURNED"].includes(ac.state)) add("AC_PREPARE", "sheet", ac.state === "RETURNED" ? "RETURNED" : "NEW", "Kiểm tra Bảng AC", ac.state === "RETURNED" ? "Bảng AC được trả lại; kiểm tra yêu cầu bổ sung trước khi gửi lại." : "Bảng AC đang soạn; kiểm tra chi phí và điều kiện gửi duyệt.", `${base}?tab=expense`, "Xem Bảng AC");
    }
    if (!input.closed && input.canManageSettlementCash && input.settlementCashPending) add("CASH", "project-settlement", "NEW", "Nghĩa vụ tiền quyết toán", "Có nghĩa vụ tiền quyết toán chưa ghi nhận đủ; bạn có quyền kiểm tra và xử lý.", `${base}?tab=close`, "Xem tiền quyết toán");
    for (const close of input.closeDecisions ?? []) if (close.canDecide) add("CLOSE_DECISION", close.id, "NEW", close.action === "REOPEN" ? "Yêu cầu mở lại tài chính" : "Yêu cầu đóng tài chính", "Yêu cầu đang chờ quyết định của Quản lý được phân công và còn đúng phiên bản.", `${base}?tab=close`, "Xem yêu cầu tài chính");
    if (!input.closed && input.liquidation?.canManage && !input.liquidation.hasSigned && requests.some(request => request.kind === "SETTLEMENT" && request.state === "APPROVED" && request.creatorId === actor.id)) {
      add("LIQUIDATION", "customer", "NEW", "Bổ sung thanh lý khách hàng", "Hồ sơ quyết toán bạn lập đã được duyệt; chưa có bản thanh lý khách đã ký để đối chiếu đóng tài chính.", `${base}?tab=close`, "Xem thanh lý khách");
    }
  }
  const order = { BLOCKING: 0, RETURNED: 1, NEW: 2, WAITING: 3 };
  const sorted = [...items.values()].sort((a, b) => order[a.group] - order[b.group]);
  const counts = { BLOCKING: 0, RETURNED: 0, NEW: 0, WAITING: 0 };
  for (const item of sorted) counts[item.group]++;
  return { items: sorted, counts, actionableCount: counts.BLOCKING + counts.RETURNED + counts.NEW, waitingCount: counts.WAITING };
}
