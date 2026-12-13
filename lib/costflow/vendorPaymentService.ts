import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { ProjectUpload } from "@/lib/projectFiles";
import { ordinaryApprovalSteps } from "./approvalChain";
import { resolveSupplierRecipient } from "./supplierReadModel";
import { normalizeVendorInvoice, validateVendorInvoiceFile, type VendorInvoiceMetadata } from "./vendorInvoice";
import type { FinanceData } from "./types";
import { appendDigitalSigningEvent } from "@/lib/workflow/signing";
import { recordApprovalEvent } from "@/lib/workflow/approvalEvents";
import { assertFreshSupplierVersions } from "./paymentResubmission";
import { preparePaymentReplacement, releasePaymentReplacementSources } from "./paymentReplacement";

export type VendorPaymentSelection = {
  projectId: string;
  stableLineId: string;
  lineId?: string;
  versionId: string;
  approvalId: string;
  approvalAttemptId: string;
  fundingSource: string;
  recipientKey: string;
  approvedAmount: string;
  alreadyApplied: string;
  amount: string;
  sourceKind: string;
  icRevisionId?: string | null;
  icLineId?: string | null;
  description?: string;
};

const positiveVnd = (value: string, label: string) => {
  if (!/^[1-9]\d*$/.test(value)) throw new Error(`${label} phải là số nguyên VND dương.`);
  return BigInt(value);
};

export function validateVendorPaymentSelection(input: { projectId: string; recipientKey: string; invoiceGross: string; lines: VendorPaymentSelection[] }) {
  if (!input.lines.length) throw new Error("Chọn ít nhất một dòng AC đã duyệt.");
  const seen = new Set<string>();
  const stableIds = new Set<string>();
  let total = BigInt(0);
  for (const line of input.lines) {
    const identity = `${line.versionId}:${line.approvalId}`;
    if (seen.has(identity)) throw new Error("Nguồn AC được chọn bị trùng.");
    if (stableIds.has(line.stableLineId)) throw new Error("Mỗi khoản AC chỉ được chọn một phiên bản trong cùng hồ sơ.");
    seen.add(identity);
    stableIds.add(line.stableLineId);
    if (line.projectId !== input.projectId) throw new Error("AC phải thuộc đúng Project.");
    if (line.sourceKind === "LEGACY_EXPENSE") throw new Error("Dữ liệu chi phí cũ chỉ để đối chiếu và không được tạo ĐNTT mới.");
    if (line.fundingSource !== "VENDOR_PAYMENT") throw new Error("ĐNTT sau AC chỉ nhận nguồn VENDOR_PAYMENT.");
    if (line.recipientKey !== input.recipientKey) throw new Error("Mọi dòng AC phải cùng NCC và tài khoản.");
    const approved = positiveVnd(line.approvedAmount, "AC đã duyệt");
    const applied = BigInt(line.alreadyApplied || "0");
    const amount = positiveVnd(line.amount, "Số tiền áp dụng");
    if (applied < 0 || amount > approved - applied) throw new Error("Số tiền ĐNTT vượt phần AC chưa áp dụng.");
    total += amount;
  }
  if (total !== positiveVnd(input.invoiceGross, "Tổng hóa đơn")) throw new Error("Tổng phân bổ AC phải bằng gross của hóa đơn.");
  return { totalAmount: total.toString(), lines: input.lines };
}

export type CreateVendorPaymentInput = {
  projectId: string;
  expectedVersion: number;
  supplierVersionId: string;
  bankVersionId: string;
  title: string;
  recipientKey: string;
  invoice: VendorInvoiceMetadata;
  files: ProjectUpload[];
  selections: Array<Pick<VendorPaymentSelection, "stableLineId" | "versionId" | "approvalId" | "approvalAttemptId" | "amount">>;
  idempotencyKey: string;
  parentRequestId?: string;
  sourceVersion?: number;
  explanation?: string;
  retainSourceFiles?: boolean;
  confirmSourceChange?: boolean;
  signatureData?: FormDataEntryValue | null;
  signaturePin?: FormDataEntryValue | null;
};

export async function createVendorPaymentDossier(actor: { id: string; role: string }, input: CreateVendorPaymentInput) {
  return prisma.$transaction(async tx => {
    const active = await tx.user.findFirst({ where: { id: actor.id, isActive: true }, select: { id: true, role: true, managerId: true } });
    const project = await tx.project.findUnique({ where: { id: input.projectId }, select: { members: { where: { userId: actor.id }, select: { userId: true } } } });
    if (!active || !project || (active.role !== "ADMIN" && (active.role !== "ACCOUNT" || !project.members.length))) throw new Error("Chỉ Account của Project hoặc Admin được lập ĐNTT.");
    const supplier = await resolveSupplierRecipient(tx, input.projectId, input.recipientKey);
    if (!supplier) throw new Error("NCC hoặc tài khoản không còn hoạt động.");
    assertFreshSupplierVersions(supplier, input);
    const verification = await tx.supplierVerification.findFirst({ where: { supplierId: supplier.supplierId, supplierVersionId: supplier.frozenSupplierVersionId, bankAccountId: supplier.bankAccountId, bankAccountVersionId: supplier.frozenBankVersionId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true, decision: true } });
    if (verification?.decision !== "VERIFIED") throw new Error("Kế toán phải xác minh đúng phiên bản NCC và tài khoản trước khi lập ĐNTT.");
    const invoice = normalizeVendorInvoice(input.invoice);
    if ((supplier.taxCode ?? "").replace(/[^0-9-]/g, "") !== invoice.sellerTaxCode) throw new Error("MST trên hóa đơn không khớp phiên bản NCC.");
    if (input.files.length > 2 || (!input.files.length && !input.parentRequestId)) throw new Error("Cần một file XML hoặc PDF; tối đa một file mỗi định dạng.");
    let files = input.files.map(validateVendorInvoiceFile);
    if (new Set(files.map(file => file.format)).size !== files.length) throw new Error("Mỗi hóa đơn chỉ có một file XML và một file PDF.");
    if (!input.idempotencyKey.trim() || input.idempotencyKey.length > 200) throw new Error("Thiếu mã chống ghi trùng hợp lệ.");
    const fileIdentity = input.files.length ? files.map(file => ({ format: file.format, name: file.name, sha256: file.sha256 })).sort((a, b) => a.format.localeCompare(b.format)) : "RETAIN_SOURCE_FILES";
    const submissionFingerprint = createHash("sha256").update(JSON.stringify({ projectId: input.projectId, creatorId: actor.id, title: input.title.trim(), recipientKey: supplier.recipientKey, supplierVersionId: input.supplierVersionId, bankVersionId: input.bankVersionId, invoice, files: fileIdentity, selections: [...input.selections].sort((a, b) => a.versionId.localeCompare(b.versionId)), sourceRequestId: input.parentRequestId ?? "", sourceVersion: input.sourceVersion ?? null, retainSourceFiles: input.retainSourceFiles ?? false, confirmSourceChange: input.confirmSourceChange ?? false, response: input.explanation?.trim() ?? "" })).digest("hex");
    const existingApps = await tx.vendorInvoiceApplication.findMany({ where: { idempotencyKey: { in: input.selections.map(item => `${input.idempotencyKey}:${item.versionId}`) } }, select: { requestId: true } });
    if (existingApps.length && existingApps.length === input.selections.length && new Set(existingApps.map(item => item.requestId)).size === 1) {
      const previous = await tx.workflowRequest.findFirst({ where: { id: existingApps[0].requestId, projectId: input.projectId, creatorId: actor.id }, select: { payload: true } });
      if ((previous?.payload as Record<string, unknown> | undefined)?.submissionFingerprint !== submissionFingerprint) throw new Error("Mã chống ghi trùng đã dùng với nội dung khác. Kiểm tra hồ sơ đã lưu trước khi gửi lại.");
      return { requestId: existingApps[0].requestId, idempotent: true };
    }
    if (existingApps.length) throw new Error("Yêu cầu này không khớp các dòng AC đã chọn trước đó. Tải lại và kiểm tra hồ sơ hiện có trước khi tạo lại.");
    const workspace = await tx.costFlowWorkspace.findUnique({ where: { projectId: input.projectId }, select: { projectId: true, data: true, version: true } });
    const data = workspace?.data as unknown as FinanceData | undefined;
    if (!workspace || !Number.isSafeInteger(input.expectedVersion) || workspace.version !== input.expectedVersion) throw new Error("Dữ liệu đã thay đổi. Tải lại trang trước khi thao tác.");
    if (data?.closed) throw new Error("Tài chính đã đóng. Cần yêu cầu Quản lý mở lại.");
    const replacement = input.parentRequestId ? await preparePaymentReplacement(tx, { projectId: input.projectId, actorId: actor.id, sourceId: input.parentRequestId, sourceVersion: input.sourceVersion ?? -1, kind: "VENDOR_PAYMENT", response: input.explanation ?? "" }) : undefined;
    const originalInvoice = replacement?.invoiceApplications[0]?.invoice;
    if (originalInvoice?.files.some(file => createHash("sha256").update(file.data).digest("hex") !== file.sha256)) throw new Error("Chứng từ hóa đơn gốc không còn khớp dấu kiểm tra. Cần đối soát trước khi thay thế.");
    if (!files.length) {
      if (!input.retainSourceFiles || !originalInvoice || originalInvoice.businessKey !== invoice.businessKey || originalInvoice.netAmount !== invoice.netAmount || originalInvoice.vatAmount !== invoice.vatAmount || originalInvoice.grossAmount !== invoice.grossAmount) throw new Error("Đã sửa thông tin hóa đơn hoặc chọn bộ file mới. Cần tải XML/PDF tương ứng cho bản thay thế.");
      if (!originalInvoice?.files.length) throw new Error("Hồ sơ nguồn thiếu file hóa đơn. Hãy bổ sung XML hoặc PDF cho bản mới.");
      files = originalInvoice.files.map(file => validateVendorInvoiceFile({ name: file.name, mimeType: file.mimeType, size: file.byteLength, data: file.data }));
    }
    if (originalInvoice && (originalInvoice.supplierVersionId !== supplier.frozenSupplierVersionId || originalInvoice.bankAccountVersionId !== supplier.frozenBankVersionId) && !input.confirmSourceChange) throw new Error("Xác nhận rõ việc đổi phiên bản NCC hoặc tài khoản so với hồ sơ nguồn trước khi ký lại.");
    if (replacement) await releasePaymentReplacementSources(tx, replacement, actor.id);
    const versions = await tx.actualCostVersion.findMany({ where: { projectId: input.projectId, id: { in: input.selections.map(item => item.versionId) }, revisionLines: { some: { projectId: input.projectId, revision: { projectId: input.projectId, state: "APPROVED" } } } }, include: { line: true, approvals: true } });
    const existingAllocations = await tx.vendorInvoiceActualCost.findMany({ where: { actualCostVersionId: { in: input.selections.map(item => item.versionId) }, applications: { some: { state: "ACTIVE" } } }, select: { actualCostVersionId: true, allocatedAmount: true } });
    const selectionRows: VendorPaymentSelection[] = input.selections.map(selected => {
      const version = versions.find(item => item.id === selected.versionId);
      const approval = version?.approvals.find(item => item.id === selected.approvalId && item.action === "APPROVED" && item.attemptId === selected.approvalAttemptId);
      if (!version || !approval || version.state !== "APPROVED" || version.line.stableLineId !== selected.stableLineId) throw new Error("AC chưa duyệt hoặc không khớp đúng phiên bản và lần duyệt.");
      return { projectId: version.projectId, stableLineId: version.line.stableLineId, lineId: version.lineId, versionId: version.id, approvalId: approval.id, approvalAttemptId: approval.attemptId, fundingSource: version.fundingSource, recipientKey: version.line.recipientKey, approvedAmount: version.amount, alreadyApplied: existingAllocations.filter(row => row.actualCostVersionId === version.id).reduce((sum, row) => sum + BigInt(row.allocatedAmount), BigInt(0)).toString(), amount: selected.amount, sourceKind: version.line.sourceKind, icRevisionId: version.line.icRevisionId, icLineId: version.line.icLineId, description: version.description };
    });
    validateVendorPaymentSelection({ projectId: input.projectId, recipientKey: supplier.recipientKey, invoiceGross: invoice.grossAmount, lines: selectionRows });
    const latestInvoice = await tx.vendorInvoice.findFirst({ where: { businessKey: invoice.businessKey }, orderBy: { version: "desc" }, include: { files: true } });
    if (latestInvoice && (!originalInvoice || originalInvoice.businessKey !== invoice.businessKey || latestInvoice.projectId !== input.projectId)) throw new Error("Hóa đơn đã tồn tại. Mở đúng hồ sơ nguồn để lập bản thay thế, không tạo thêm nghĩa vụ.");
    if (await tx.vendorInvoiceApplication.count({ where: { state: "ACTIVE", invoice: { businessKey: invoice.businessKey } } })) throw new Error("Hóa đơn đang được hồ sơ khác sử dụng.");
    const chain = ordinaryApprovalSteps({ directManagerId: active.managerId, accountantId: data?.config.accountantId ?? "", ceoId: data?.config.ceoId ?? "" });
    if (chain.some(step => !step.assigneeId)) throw new Error("Cần cấu hình đủ Quản lý, Kế toán và CEO trước khi trình ĐNTT.");
    const assignees = [...new Set(chain.map(step => step.assigneeId))];
    if (await tx.user.count({ where: { id: { in: assignees }, isActive: true } }) !== assignees.length) throw new Error("Thiếu người xử lý đang hoạt động.");
    const frozenTuple = { recipientKey: supplier.recipientKey, supplierId: supplier.supplierId, frozenSupplierVersionId: supplier.frozenSupplierVersionId, frozenSupplierVersion: supplier.frozenSupplierVersion, bankAccountId: supplier.bankAccountId, frozenBankVersionId: supplier.frozenBankVersionId, frozenBankVersion: supplier.frozenBankVersion, accountFingerprint: supplier.accountFingerprint };
    const sourceManifest = selectionRows.map(row => ({ stableLineId: row.stableLineId, actualCostVersionId: row.versionId, approvalId: row.approvalId, approvalAttemptId: row.approvalAttemptId, icRevisionId: row.icRevisionId, icLineId: row.icLineId, icEvidenceIds: data?.revisions.find(revision => revision.id === row.icRevisionId)?.lines.find(line => line.id === row.icLineId)?.evidenceIds ?? [] }));
    const sameFiles = originalInvoice && files.length === originalInvoice.files.length && files.every(file => originalInvoice.files.some(old => old.format === file.format && old.name === file.name && old.sha256 === file.sha256));
    const sameSelections = replacement && replacement.invoiceApplications.length === input.selections.length && input.selections.every(selected => replacement.invoiceApplications.some(old => old.invoiceActualCost.stableLineId === selected.stableLineId && old.invoiceActualCost.actualCostVersionId === selected.versionId && old.invoiceActualCost.approvalId === selected.approvalId && old.invoiceActualCost.approvalAttemptId === selected.approvalAttemptId && old.amount === selected.amount));
    const reuseInvoice = originalInvoice && latestInvoice?.id === originalInvoice.id && originalInvoice.businessKey === invoice.businessKey && originalInvoice.netAmount === invoice.netAmount && originalInvoice.vatAmount === invoice.vatAmount && originalInvoice.grossAmount === invoice.grossAmount && originalInvoice.supplierVersionId === supplier.frozenSupplierVersionId && originalInvoice.bankAccountVersionId === supplier.frozenBankVersionId && sameFiles && sameSelections;
    const invoiceRow = reuseInvoice ? await tx.vendorInvoice.update({ where: { id: originalInvoice.id }, data: { state: "SUBMITTED" }, include: { files: { select: { id: true, format: true, name: true, sha256: true } } } }) : await tx.vendorInvoice.create({ data: {
      projectId: input.projectId, supplierId: supplier.supplierId, supplierVersionId: supplier.frozenSupplierVersionId, bankAccountId: supplier.bankAccountId, bankAccountVersionId: supplier.frozenBankVersionId,
      businessKey: invoice.businessKey, version: (latestInvoice?.version ?? 0) + 1, supersedesId: originalInvoice?.id ?? null,
      invoiceNumber: invoice.invoiceNumber, symbol: invoice.symbol, issuedAt: new Date(`${invoice.issuedAt}T00:00:00.000Z`), sellerTaxCode: invoice.sellerTaxCode, netAmount: invoice.netAmount, vatAmount: invoice.vatAmount, grossAmount: invoice.grossAmount,
      state: "SUBMITTED", sourceSnapshot: { frozenTuple, verificationId: verification.id, sourceManifest }, createdById: actor.id, submittedAt: new Date(),
      files: { create: files.map(file => ({ format: file.format, name: file.name, mimeType: file.mimeType, byteLength: file.byteLength, data: file.data, sha256: file.sha256, metadataHash: createHash("sha256").update(JSON.stringify(invoice)).digest("hex"), createdById: actor.id })) },
    }, include: { files: { select: { id: true, format: true, name: true, sha256: true } } } });
    const invoiceManifestFiles = invoiceRow.files.map(file => ({ invoiceId: invoiceRow.id, invoiceFileId: file.id, format: file.format, name: file.name, sha256: file.sha256, kind: `VAT_${file.format}` }));
    const attemptId = randomUUID();
    const payload = JSON.parse(JSON.stringify({ submissionFingerprint, normalizedPayment: true, postAcVendorPayment: true, amount: invoice.grossAmount, milestone: `Hóa đơn ${invoice.invoiceNumber}`, explanation: input.explanation?.trim() ?? "", invoice: { ...invoice, invoiceId: invoiceRow.id, version: invoiceRow.version, files: invoiceRow.files.map(file => ({ id: file.id, format: file.format, name: file.name, sha256: file.sha256 })) }, vendorSnapshots: [frozenTuple], actualCostManifest: sourceManifest, ...(replacement ? { replacement: replacement.history, resubmission: { sourceRequestId: replacement.source.id, sourceAttemptId: replacement.source.currentAttemptId ?? "", response: input.explanation!.trim() } } : {}) }));
    const requestData = { title: input.title.trim() || `ĐNTT hóa đơn ${invoice.invoiceNumber}`, cashAssigneeId: replacement?.source.cashAssigneeId ?? actor.id, state: "SUBMITTED", steps: JSON.parse(JSON.stringify(chain)), currentStep: 0, currentAttemptId: attemptId, currentStepArrivedAt: new Date(), payload };
    const draft = replacement?.draft;
    const request = draft ? await tx.workflowRequest.update({ where: { id: draft.id, version: draft.version, state: "DRAFT" }, data: { ...requestData, version: { increment: 1 } } }) : await tx.workflowRequest.create({ data: { ...requestData, projectId: input.projectId, module: "COSTFLOW", kind: "VENDOR_PAYMENT", creatorId: actor.id, parentId: replacement?.source.id ?? null } });
    if (draft) {
      if (await tx.vendorInvoiceApplication.count({ where: { requestId: draft.id } })) throw new Error("Bản nháp đã có phân bổ, không được thay thế nội dung tự động.");
      await tx.paymentLineDiscussion.deleteMany({ where: { requestId: draft.id } });
      await tx.paymentRequestLine.deleteMany({ where: { requestId: draft.id } });
      await tx.paymentRecipientSnapshot.deleteMany({ where: { requestId: draft.id } });
    }
    await tx.paymentRecipientSnapshot.create({ data: { projectId: input.projectId, requestId: request.id, recipientKey: supplier.recipientKey, recipientType: "VENDOR", displayName: supplier.displayName, bankName: supplier.bankName, accountLast4: supplier.accountLast4, sourceVersion: supplier.frozenSupplierVersion, totalAmount: invoice.grossAmount } });
    for (const [position, row] of selectionRows.entries()) {
      const paymentLine = await tx.paymentRequestLine.create({ data: { projectId: input.projectId, requestId: request.id, stableKey: `VAT:${invoiceRow.id}:${row.stableLineId}`, position, description: row.description ?? `Thanh toán AC ${row.stableLineId}`, amount: row.amount, icRevisionId: row.icRevisionId ?? "UNBUDGETED", icLineId: row.icLineId ?? "UNBUDGETED", sourceSnapshot: { invoiceId: invoiceRow.id, actualCostVersionId: row.versionId, approvalId: row.approvalId, approvalAttemptId: row.approvalAttemptId, icRevisionId: row.icRevisionId, icLineId: row.icLineId, icEvidenceIds: sourceManifest[position].icEvidenceIds }, recipientKey: supplier.recipientKey, evidenceManifest: invoiceManifestFiles } });
      const oldAllocation = reuseInvoice ? replacement!.invoiceApplications.find(old => old.invoiceActualCost.actualCostVersionId === row.versionId && old.invoiceActualCost.approvalId === row.approvalId)!.invoiceActualCost : null;
      const allocation = oldAllocation ?? await tx.vendorInvoiceActualCost.create({ data: { invoiceId: invoiceRow.id, projectId: input.projectId, actualCostLineId: row.lineId!, actualCostVersionId: row.versionId, approvalId: row.approvalId, approvalAttemptId: row.approvalAttemptId, stableLineId: row.stableLineId, icRevisionId: row.icRevisionId, icLineId: row.icLineId, recipientKey: row.recipientKey, approvedAmount: row.approvedAmount, allocatedAmount: row.amount, sourceSnapshot: sourceManifest[position] } });
      await tx.vendorInvoiceApplication.create({ data: { invoiceId: invoiceRow.id, invoiceActualCostId: allocation.id, projectId: input.projectId, requestId: request.id, paymentLineId: paymentLine.id, amount: row.amount, idempotencyKey: `${input.idempotencyKey}:${row.versionId}`, sourceSnapshot: sourceManifest[position] } });
    }
    await appendDigitalSigningEvent(tx, { requestId: request.id, version: request.version, kind: request.kind, role: "CREATOR", actorId: actor.id, signatureData: input.signatureData, signaturePin: input.signaturePin, commandKey: `SUBMIT:${attemptId}:CREATOR` });
    await recordApprovalEvent(tx, { requestId: request.id, module: request.module, attemptId, submittedVersion: request.version, mutationVersion: request.version, stepIndex: 0, role: chain[0].role, actorId: actor.id, action: "SUBMIT", details: replacement ? JSON.parse(JSON.stringify({ replacement: replacement.history, invoiceVersion: invoiceRow.version })) : undefined, recipients: [chain[0].assigneeId] });
    if ((await tx.costFlowWorkspace.updateMany({ where: { projectId: input.projectId, version: input.expectedVersion }, data: { version: { increment: 1 } } })).count !== 1) throw new Error("Dữ liệu đã thay đổi. Tải lại trang trước khi thao tác.");
    await tx.costFlowHistory.create({ data: { projectId: input.projectId, actorId: actor.id, action: replacement ? "REPLACE_VENDOR_PAYMENT" : "VENDOR_PAYMENT", version: input.expectedVersion + 1, snapshot: workspace.data as Prisma.InputJsonValue } });
    return { requestId: request.id, invoiceId: invoiceRow.id, idempotent: false };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}
