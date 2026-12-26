import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { validateSteps, type ApprovalStep } from "@/lib/workflow/approval";
import { appendDigitalSigningEvent } from "@/lib/workflow/signing";
import { recordApprovalEvent } from "@/lib/workflow/approvalEvents";
import { resolveSupplierRecipient } from "./supplierReadModel";
import { assertReturnedPaymentSource, paymentResubmissionSources } from "./paymentResubmission";

const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** Caller owns the Serializable transaction, project permission and workspace CAS.
 * Resubmission amends the response/title. Immutable money/source corrections require
 * the linked replacement API rather than this compatibility path.
 */
export async function resubmitRetainedPayment(tx: Prisma.TransactionClient, input: {
  projectId: string; actorId: string; sourceId: string; sourceVersion: number;
  title: string; response: string; chain: ApprovalStep[];
  signatureData: FormDataEntryValue | null; signaturePin: FormDataEntryValue | null;
}) {
  validateSteps(input.chain);
  const parent = await tx.workflowRequest.findUnique({ where: { id: input.sourceId }, include: { paymentLines: { orderBy: { position: "asc" } }, paymentRecipients: true } });
  if (!parent || !["REIMBURSEMENT", "VENDOR_PAYMENT"].includes(parent.kind)) throw new Error("Không tìm thấy hồ sơ thanh toán nguồn.");
  assertReturnedPaymentSource(parent, { projectId: input.projectId, actorId: input.actorId, kind: parent.kind, version: input.sourceVersion });
  if (!input.response.trim() || !input.title.trim()) throw new Error("Cần tên hồ sơ và phản hồi nội dung được yêu cầu sửa.");
  if (!parent.paymentLines.length || !parent.paymentRecipients.length) throw new Error("Hồ sơ cũ thiếu nguồn đối soát. Cần kiểm tra trước khi trình lại.");
  if (await tx.costFlowCash.count({ where: { requestId: parent.id } })) throw new Error("Hồ sơ đã có giao dịch tiền. Cần đối soát trước khi trình lại.");
  const children = await tx.workflowRequest.findMany({ where: { parentId: parent.id }, include: { paymentLines: true, paymentRecipients: true } });
  if (children.some(child => !["DRAFT", "WITHDRAWN", "CANCELLED"].includes(child.state))) throw new Error("Hồ sơ đã có bản trình lại. Tải lại để mở đúng bản sửa.");
  const drafts = children.filter(child => child.state === "DRAFT");
  if (drafts.length > 1 || drafts.some(draft => draft.creatorId !== input.actorId || draft.kind !== parent.kind || draft.projectId !== input.projectId)) throw new Error("Bản sửa liên kết không khớp hồ sơ nguồn.");
  const payload = object(parent.payload);
  if (new Set(parent.paymentRecipients.map(row => row.recipientKey)).size !== parent.paymentRecipients.length
    || parent.paymentLines.some(line => line.projectId !== input.projectId || !/^\d+$/.test(line.amount) || !parent.paymentRecipients.some(row => row.recipientKey === line.recipientKey))
    || parent.paymentRecipients.some(row => row.projectId !== input.projectId || parent.paymentLines.filter(line => line.recipientKey === row.recipientKey).reduce((sum, line) => sum + BigInt(line.amount), BigInt(0)).toString() !== row.totalAmount)
    || parent.paymentLines.reduce((sum, line) => sum + BigInt(line.amount), BigInt(0)).toString() !== String(payload.amount ?? "")) throw new Error("Số tiền hoặc người nhận không khớp hồ sơ nguồn. Cần đối soát trước khi trình lại.");
  const vendor = parent.kind === "VENDOR_PAYMENT";
  if (vendor && payload.postAcVendorPayment !== true) throw new Error("Hồ sơ NCC cũ cần đối soát hóa đơn trước khi trình lại.");
  const oldApps = vendor ? await tx.vendorInvoiceApplication.findMany({ where: { projectId: input.projectId, requestId: parent.id }, include: { invoiceActualCost: true, invoice: { include: { files: true } } } }) : [];
  const refs = vendor ? oldApps.map(app => ({ stableLineId: app.invoiceActualCost.stableLineId, versionId: app.invoiceActualCost.actualCostVersionId, approvalEventId: app.invoiceActualCost.approvalId, approvalAttemptId: app.invoiceActualCost.approvalAttemptId })) : paymentResubmissionSources(parent.paymentLines);
  if (!refs.length || new Set(refs.map(ref => ref.stableLineId)).size !== refs.length) throw new Error("Nguồn AC của hồ sơ cũ thiếu hoặc bị trùng.");
  const versions = await tx.actualCostVersion.findMany({ where: { projectId: input.projectId, id: { in: refs.map(ref => ref.versionId) }, state: "APPROVED", revisionLines: { some: { projectId: input.projectId, revision: { projectId: input.projectId, state: "APPROVED" } } } }, include: { line: true, approvals: true } });
  for (const ref of refs) {
    const version = versions.find(version => version.id === ref.versionId && version.line.stableLineId === ref.stableLineId);
    if (!version || !version.approvals.some(approval => approval.id === ref.approvalEventId && approval.attemptId === ref.approvalAttemptId && approval.action === "APPROVED")) throw new Error("Nguồn AC đã duyệt không còn khớp đúng phiên bản và lần duyệt.");
    if (!parent.paymentRecipients.some(recipient => recipient.recipientKey === version.line.recipientKey)) throw new Error("Người nhận của AC không khớp hồ sơ nguồn.");
  }
  if (await tx.settlementLock.count({ where: { projectId: input.projectId, actualCostApplication: { versionId: { in: refs.map(ref => ref.versionId) } } } })) throw new Error("Nguồn AC đã khóa trong quyết toán, không thể trình lại hồ sơ cũ.");
  let retainedAdvanceIds: string[] = [];
  if (vendor) {
    if (oldApps.length !== parent.paymentLines.length || new Set(oldApps.map(app => app.invoiceId)).size !== 1 || oldApps.some(app => app.state !== "RELEASED")) throw new Error("Phân bổ hóa đơn nguồn chưa được giải phóng đầy đủ.");
    const tuples = Array.isArray(payload.vendorSnapshots) ? payload.vendorSnapshots.map(object) : [];
    if (tuples.length !== 1) throw new Error("Thiếu phiên bản NCC và tài khoản của hồ sơ nguồn.");
    const tuple = tuples[0];
    const current = await resolveSupplierRecipient(tx, input.projectId, String(tuple.recipientKey ?? ""));
    if (!current || current.frozenSupplierVersionId !== tuple.frozenSupplierVersionId || current.frozenBankVersionId !== tuple.frozenBankVersionId || current.accountFingerprint !== tuple.accountFingerprint) throw new Error("NCC hoặc tài khoản đã đổi phiên bản. Cần đối soát trước khi trình lại.");
    const verification = await tx.supplierVerification.findFirst({ where: { supplierId: current.supplierId, supplierVersionId: current.frozenSupplierVersionId, bankAccountId: current.bankAccountId, bankAccountVersionId: current.frozenBankVersionId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
    if (verification?.decision !== "VERIFIED") throw new Error("Kế toán cần xác minh đúng phiên bản NCC và tài khoản.");
    for (const app of oldApps) {
      const source = parent.paymentLines.find(line => line.id === app.paymentLineId);
      const snapshot = object(source?.sourceSnapshot);
      const allocation = app.invoiceActualCost;
      if (app.invoice.projectId !== input.projectId || app.invoice.supplierId !== current.supplierId || app.invoice.supplierVersionId !== current.frozenSupplierVersionId || app.invoice.bankAccountId !== current.bankAccountId || app.invoice.bankAccountVersionId !== current.frozenBankVersionId) throw new Error("Hóa đơn không khớp phiên bản NCC và tài khoản của hồ sơ nguồn.");
      if (!source || source.amount !== app.amount || app.amount !== allocation.allocatedAmount || snapshot.invoiceId !== app.invoiceId || snapshot.actualCostVersionId !== allocation.actualCostVersionId || snapshot.approvalId !== allocation.approvalId || snapshot.approvalAttemptId !== allocation.approvalAttemptId) throw new Error("Phân bổ hoặc chứng từ hóa đơn không khớp hồ sơ nguồn.");
      if (!app.invoice.files.length || app.invoice.files.some(file => createHash("sha256").update(file.data).digest("hex") !== file.sha256)) throw new Error("Chứng từ hóa đơn gốc thiếu hoặc không còn khớp dấu kiểm tra.");
      const documents = Array.isArray(source.evidenceManifest) ? source.evidenceManifest.map(object) : [];
      if (documents.length !== app.invoice.files.length || app.invoice.files.some(file => !documents.some(document => document.sha256 === file.sha256 && document.name === file.name))) throw new Error("Bộ chứng từ không khớp hóa đơn của hồ sơ nguồn.");
      const invoicePayload = object(payload.invoice);
      if (invoicePayload.issuedAt !== app.invoice.issuedAt.toISOString().slice(0, 10) || invoicePayload.invoiceNumber !== app.invoice.invoiceNumber || invoicePayload.symbol !== app.invoice.symbol || invoicePayload.sellerTaxCode !== app.invoice.sellerTaxCode || invoicePayload.netAmount !== app.invoice.netAmount || invoicePayload.vatAmount !== app.invoice.vatAmount || invoicePayload.grossAmount !== app.invoice.grossAmount || app.invoice.grossAmount !== String(payload.amount)) throw new Error("Thông tin hóa đơn không khớp hồ sơ nguồn. Cần đối soát trước khi trình lại.");
      if (await tx.vendorInvoiceApplication.count({ where: { invoiceId: app.invoiceId, state: "ACTIVE" } })) throw new Error("Hóa đơn đang được một hồ sơ khác sử dụng.");
      const other = await tx.vendorInvoiceApplication.findMany({ where: { projectId: input.projectId, state: "ACTIVE", invoiceActualCost: { actualCostVersionId: allocation.actualCostVersionId } }, select: { amount: true } });
      const approved = versions.find(version => version.id === allocation.actualCostVersionId)!;
      if (other.reduce((sum, row) => sum + BigInt(row.amount), BigInt(app.amount)) > BigInt(approved.amount)) throw new Error("Nguồn AC không còn đủ phần chưa sử dụng cho hóa đơn.");
    }
  } else {
    const applications = await tx.actualCostApplication.findMany({ where: { projectId: input.projectId, requestId: parent.id } });
    if (applications.length !== refs.length || applications.some(app => !refs.some(ref => ref.versionId === app.versionId && ref.approvalEventId === app.approvalId) || versions.find(version => version.id === app.versionId)?.amount !== app.amount || app.recipientKey !== payload.recipientKey)) throw new Error("Phân bổ AC không khớp hồ sơ nguồn.");
    if (await tx.actualCostApplication.count({ where: { projectId: input.projectId, versionId: { in: refs.map(ref => ref.versionId) }, state: "ACTIVE", requestId: { not: parent.id }, request: { state: { notIn: ["WITHDRAWN", "REJECTED", "CANCELLED"] } } } })) throw new Error("AC đang được hồ sơ khác sử dụng.");
    const explicitIds = Array.isArray(payload.advanceApplicationIds) ? payload.advanceApplicationIds.filter((id): id is string => typeof id === "string") : [];
    const advances = await tx.advanceApplication.findMany({ where: { projectId: input.projectId, ...(explicitIds.length ? { id: { in: explicitIds } } : { expenseId: refs.length === 1 ? refs[0].stableLineId : `AC_SET:${parent.id}` }) } });
    if (advances.some(row => row.state !== "ACTIVE") || (advances.length && await tx.settlementLock.count({ where: { advanceApplicationId: { in: advances.map(row => row.id) } } }))) throw new Error("Nguồn tạm ứng đã giải phóng hoặc khóa trong quyết toán. Cần lập bản thay thế và chọn lại nguồn.");
    const sourceLineIds = Array.isArray(payload.advanceLineIds) ? payload.advanceLineIds.filter((id): id is string => typeof id === "string").sort() : [];
    if (JSON.stringify(sourceLineIds) !== JSON.stringify(advances.map(row => row.advanceLineId).sort())) throw new Error("Nguồn phân bổ tạm ứng không khớp hồ sơ cũ.");
    if (advances.reduce((sum, row) => sum + BigInt(row.amount), BigInt(0)).toString() !== String(payload.advance ?? "0") || advances.some(row => row.recipientKey !== payload.recipientKey) || (explicitIds.length && advances.length !== explicitIds.length)) throw new Error("Phân bổ tạm ứng không khớp hồ sơ nguồn. Cần đối soát trước khi trình lại.");
    retainedAdvanceIds = advances.map(row => row.id);
    // Keep reservation identities: no second allocation and no FIFO selection.
    await tx.actualCostApplication.updateMany({ where: { requestId: parent.id, state: "ACTIVE" }, data: { state: "RELEASED", releasedAt: new Date() } });
  }
  const attemptId = randomUUID();
  const nextPayload = json({ ...payload, ...(vendor ? {} : { advanceApplicationIds: retainedAdvanceIds }), explanation: input.response.trim(), resubmission: { sourceRequestId: parent.id, sourceAttemptId: parent.currentAttemptId ?? "", response: input.response.trim() } });
  const draft = drafts[0];
  const saved = draft
    ? await tx.workflowRequest.update({ where: { id: draft.id, version: draft.version, state: "DRAFT" }, data: { title: input.title.trim(), payload: nextPayload, state: "SUBMITTED", steps: json(input.chain), currentStep: 0, currentAttemptId: attemptId, currentStepArrivedAt: new Date(), version: { increment: 1 } } })
    : await tx.workflowRequest.create({ data: { projectId: input.projectId, module: "COSTFLOW", kind: parent.kind, creatorId: input.actorId, cashAssigneeId: parent.cashAssigneeId, parentId: parent.id, title: input.title.trim(), payload: nextPayload, state: "SUBMITTED", steps: json(input.chain), currentAttemptId: attemptId, currentStepArrivedAt: new Date() } });
  // Only the unsubmitted successor may be replaced; parent rows/files stay immutable.
  if (draft) {
    await tx.paymentLineDiscussion.deleteMany({ where: { requestId: draft.id } });
    await tx.paymentRequestLine.deleteMany({ where: { requestId: draft.id } });
    await tx.paymentRecipientSnapshot.deleteMany({ where: { requestId: draft.id } });
  }
  for (const recipient of parent.paymentRecipients) {
    await tx.paymentRecipientSnapshot.create({ data: { projectId: input.projectId, requestId: saved.id, recipientKey: recipient.recipientKey, recipientType: recipient.recipientType, displayName: recipient.displayName, bankName: recipient.bankName, accountLast4: recipient.accountLast4, sourceVersion: recipient.sourceVersion, totalAmount: recipient.totalAmount } });
  }
  for (const line of parent.paymentLines) {
    const copied = await tx.paymentRequestLine.create({ data: { projectId: input.projectId, requestId: saved.id, stableKey: line.stableKey, position: line.position, description: line.description, amount: line.amount, icRevisionId: line.icRevisionId, icLineId: line.icLineId, recipientKey: line.recipientKey, sourceSnapshot: json(line.sourceSnapshot), evidenceManifest: json(line.evidenceManifest) } });
    if (vendor) {
      const old = oldApps.find(app => app.paymentLineId === line.id)!;
      await tx.vendorInvoiceApplication.create({ data: { projectId: input.projectId, requestId: saved.id, paymentLineId: copied.id, invoiceId: old.invoiceId, invoiceActualCostId: old.invoiceActualCostId, amount: old.amount, idempotencyKey: `RESUBMIT:${attemptId}:${old.id}`, sourceSnapshot: json(old.sourceSnapshot) } });
      await tx.vendorInvoice.update({ where: { id: old.invoiceId }, data: { state: "SUBMITTED" } });
    }
  }
  if (!vendor) for (const ref of refs) {
    const version = versions.find(version => version.id === ref.versionId)!;
    await tx.actualCostApplication.create({ data: { projectId: input.projectId, requestId: saved.id, lineId: version.lineId, versionId: version.id, approvalId: ref.approvalEventId, recipientKey: version.line.recipientKey, amount: version.amount, createdById: input.actorId } });
  }
  await appendDigitalSigningEvent(tx, { requestId: saved.id, version: saved.version, kind: saved.kind, role: "CREATOR", actorId: input.actorId, signatureData: input.signatureData, signaturePin: input.signaturePin, commandKey: `SUBMIT:${attemptId}:CREATOR` });
  await recordApprovalEvent(tx, { requestId: saved.id, module: saved.module, attemptId, submittedVersion: saved.version, mutationVersion: saved.version, stepIndex: 0, role: input.chain[0].role, actorId: input.actorId, action: "SUBMIT", details: json({ sourceRequestId: parent.id, retainedSources: true }), recipients: [input.chain[0].assigneeId] });
  return saved.id;
}
