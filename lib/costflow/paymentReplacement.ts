import "server-only";
import type { Prisma } from "@prisma/client";
import { assertReturnedPaymentSource } from "./paymentResubmission";

const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const strings = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

export type PaymentReplacementHistory = {
  sourceRequestId: string; sourceVersion: number; sourceAttemptId: string;
  actualApplications: { id: string; versionId: string; approvalId: string; amount: string }[];
  advanceApplications: { id: string; advanceRequestId: string; advanceLineId: string; amount: string }[];
  invoiceApplications: { id: string; invoiceId: string; amount: string }[];
};

export async function paymentAdvanceUses(tx: Prisma.TransactionClient, source: { id: string; projectId: string | null; payload: unknown }) {
  if (!source.projectId) throw new Error("Hồ sơ nguồn thiếu dự án.");
  const body = object(source.payload);
  const ids = strings(body.advanceApplicationIds);
  const expenses = strings(body.expenseIds);
  const rows = await tx.advanceApplication.findMany({ where: {
    projectId: source.projectId,
    OR: [
      { applicationRequestId: source.id },
      ...(ids.length ? [{ id: { in: ids } }] : []),
      ...(!ids.length ? [{ applicationRequestId: null, expenseId: expenses.length === 1 ? expenses[0] : `AC_SET:${source.id}` }] : []),
    ],
  }, include: { settlementLocks: { select: { id: true }, take: 1 } } });
  const expectedAmount = String(body.advance ?? "0");
  const expectedLines = strings(body.advanceLineIds).sort();
  if (!/^\d+$/.test(expectedAmount) || rows.some(row => row.recipientKey !== body.recipientKey || row.settlementLocks.length)
    || rows.reduce((sum, row) => sum + BigInt(row.amount), BigInt(0)).toString() !== expectedAmount
    || JSON.stringify(rows.map(row => row.advanceLineId).sort()) !== JSON.stringify(expectedLines)
    || (ids.length && JSON.stringify(rows.map(row => row.id).sort()) !== JSON.stringify([...ids].sort()))) throw new Error("Phân bổ tạm ứng cũ thiếu, không khớp hoặc đã quyết toán. Cần đối soát hồ sơ nguồn.");
  return rows;
}

export async function preparePaymentReplacement(tx: Prisma.TransactionClient, input: { projectId: string; actorId: string; sourceId: string; sourceVersion: number; kind: string; response: string }) {
  const source = await tx.workflowRequest.findUnique({ where: { id: input.sourceId }, include: {
    paymentLines: { orderBy: { position: "asc" } }, paymentRecipients: true,
    actualCostApplications: { include: { settlementLocks: { select: { id: true }, take: 1 } } },
  } });
  if (!source || source.module !== "COSTFLOW") throw new Error("Không tìm thấy hồ sơ nguồn của bản thay thế.");
  assertReturnedPaymentSource(source, { projectId: input.projectId, actorId: input.actorId, kind: input.kind, version: input.sourceVersion });
  if (!input.response.trim()) throw new Error("Cần phản hồi nội dung được yêu cầu sửa khi lập bản thay thế.");
  if (!source.paymentLines.length || !source.paymentRecipients.length) throw new Error("Hồ sơ cũ thiếu nguồn tiền chuẩn hóa; cần đối soát trước khi thay thế.");
  if (await tx.costFlowCash.count({ where: { requestId: source.id } })) throw new Error("Hồ sơ đã có tiền thực tế. Sử dụng luồng đối soát và điều chỉnh, không thay thế hồ sơ chưa chi.");
  const children = await tx.workflowRequest.findMany({ where: { parentId: source.id, state: { notIn: ["WITHDRAWN", "CANCELLED"] } }, select: { id: true, kind: true, creatorId: true, projectId: true, version: true, state: true } });
  if (children.length > 1 || children.some(child => child.state !== "DRAFT" || child.kind !== input.kind || child.creatorId !== input.actorId || child.projectId !== input.projectId)) throw new Error("Đã có bản thay thế. Tải lại để mở đúng hồ sơ mới nhất.");
  const advances = input.kind === "REIMBURSEMENT" ? await paymentAdvanceUses(tx, source) : [];
  const invoiceApplications = input.kind === "VENDOR_PAYMENT" ? await tx.vendorInvoiceApplication.findMany({ where: { requestId: source.id, projectId: input.projectId }, include: { invoice: { include: { files: true } }, invoiceActualCost: true } }) : [];
  const versionIds = [...new Set([...source.actualCostApplications.map(row => row.versionId), ...invoiceApplications.map(row => row.invoiceActualCost.actualCostVersionId)])];
  if (source.actualCostApplications.some(row => row.settlementLocks.length) || (versionIds.length && await tx.settlementLock.count({ where: { projectId: input.projectId, actualCostApplication: { versionId: { in: versionIds } } } }))) throw new Error("Nguồn AC đã khóa trong quyết toán. Cần sửa theo phạm vi điều chỉnh đã được duyệt.");
  if (input.kind === "REIMBURSEMENT" && !source.actualCostApplications.length) throw new Error("Thiếu liên kết AC của hồ sơ nguồn.");
  if (input.kind === "VENDOR_PAYMENT" && (!invoiceApplications.length || new Set(invoiceApplications.map(row => row.invoiceId)).size !== 1)) throw new Error("Không xác định được hóa đơn gốc của hồ sơ nguồn.");
  const history: PaymentReplacementHistory = {
    sourceRequestId: source.id, sourceVersion: source.version, sourceAttemptId: source.currentAttemptId ?? "",
    actualApplications: source.actualCostApplications.map(row => ({ id: row.id, versionId: row.versionId, approvalId: row.approvalId, amount: row.amount })),
    advanceApplications: advances.map(row => ({ id: row.id, advanceRequestId: row.advanceRequestId, advanceLineId: row.advanceLineId, amount: row.amount })),
    invoiceApplications: invoiceApplications.map(row => ({ id: row.id, invoiceId: row.invoiceId, amount: row.amount })),
  };
  return { source, draft: children[0], advances, invoiceApplications, history };
}

/** Must execute in the same Serializable transaction as the successor and signing. */
export async function releasePaymentReplacementSources(tx: Prisma.TransactionClient, prepared: Awaited<ReturnType<typeof preparePaymentReplacement>>, actorId: string) {
  const releasedAt = new Date();
  await tx.actualCostApplication.updateMany({ where: { requestId: prepared.source.id, state: "ACTIVE" }, data: { state: "RELEASED", releasedAt } });
  if (prepared.advances.length) await tx.advanceApplication.updateMany({ where: { projectId: prepared.source.projectId!, id: { in: prepared.advances.map(row => row.id) }, state: "ACTIVE" }, data: { state: "RELEASED", releasedAt, releasedById: actorId } });
  if (prepared.invoiceApplications.length) await tx.vendorInvoiceApplication.updateMany({ where: { requestId: prepared.source.id, state: "ACTIVE" }, data: { state: "RELEASED", releasedAt } });
  if (prepared.invoiceApplications.length) await tx.vendorInvoice.updateMany({ where: { id: { in: [...new Set(prepared.invoiceApplications.map(row => row.invoiceId))] } }, data: { state: prepared.source.state } });
}
