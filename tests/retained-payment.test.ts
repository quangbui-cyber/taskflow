import test from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { resubmitRetainedPayment } from "../lib/costflow/retainedPayment";

const reference = { stableLineId: "stable-1", versionId: "approved-old", approvalEventId: "approval-old", approvalAttemptId: "attempt-old" };
const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJ1sAAAAASUVORK5CYII=";
const input = { projectId: "project", actorId: "creator", sourceId: "parent", sourceVersion: 5, title: "Bản trình lại", response: "Bổ sung giải trình", chain: [{ role: "MANAGER", assigneeId: "manager" }], signatureData: png, signaturePin: "246810" };

async function fixture() {
  const writes: { model: string; data: Record<string, unknown> }[] = [];
  const parent = { id: "parent", projectId: "project", creatorId: "creator", cashAssigneeId: "creator", kind: "REIMBURSEMENT", state: "RETURNED", version: 5, currentAttemptId: "original-attempt", payload: { recipientKey: "USER:creator", advance: "120", actual: "100", amount: "20", refund: "20", advanceLineIds: ["advance-line"] }, paymentLines: [{ id: "old-line", stableKey: "old-key", position: 0, projectId: "project", amount: "20", description: "Đối soát", icRevisionId: "historical-ic", icLineId: "historical-line", recipientKey: "USER:creator", sourceSnapshot: { approvedActualRefs: [reference] }, evidenceManifest: [{ id: "original-proof", name: "Nguồn gốc", sha256: "original-hash" }] }], paymentRecipients: [{ id: "old-recipient", projectId: "project", recipientKey: "USER:creator", recipientType: "EMPLOYEE", displayName: "Nhân sự", totalAmount: "20", bankName: null, accountLast4: null, sourceVersion: null }] };
  const version = { id: "approved-old", projectId: "project", lineId: "actual-line", amount: "100", line: { stableLineId: "stable-1", recipientKey: "USER:creator" }, approvals: [{ id: "approval-old", attemptId: "attempt-old", action: "APPROVED" }] };
  const advance = { id: "reservation-original", state: "ACTIVE", projectId: "project", advanceLineId: "advance-line", advanceRequestId: "advance", expenseId: "stable-1", recipientKey: "USER:creator", amount: "120" };
  const options = { lockCount: 0, children: [] as Record<string, unknown>[], cashCount: 0, otherUses: 0, versions: [version], advances: [advance] };
  const create = (model: string) => async ({ data }: { data: Record<string, unknown> }) => { writes.push({ model, data }); return { ...data, id: `${model}-new`, version: 1 }; };
  const pinHash = await bcrypt.hash(input.signaturePin, 4);
  const tx = {
    workflowRequest: { findUnique: async () => parent, findMany: async () => options.children, create: create("request"), update: create("draft") },
    settlementLock: { count: async () => options.lockCount },
    costFlowCash: { count: async () => options.cashCount },
    actualCostVersion: { findMany: async () => options.versions },
    actualCostApplication: { findMany: async () => [{ versionId: "approved-old", approvalId: "approval-old", recipientKey: "USER:creator", amount: "100" }], count: async () => options.otherUses, updateMany: create("release"), create: create("actual-use") },
    advanceApplication: { findMany: async () => options.advances },
    paymentRecipientSnapshot: { create: create("recipient") }, paymentRequestLine: { create: create("line") },
    user: { findFirst: async () => ({ signaturePinHash: pinHash }) },
    workflowSigningLifecycle: { findUnique: async () => null, create: create("signing-lifecycle") },
    workflowSigningCommand: { findUnique: async () => null, create: create("signing-command") },
    workflowSigningEvent: { findUnique: async () => null, findFirst: async () => null, create: create("signature"), count: async () => 1 },
    workflowApprovalEvent: { create: create("submit-event") },
  } as unknown as Prisma.TransactionClient;
  return { tx, parent, version, options, writes };
}

test("returned reimbursement preserves original AC/IC/evidence, reuses one advance reservation and creates fresh signing attempt", async () => {
  const f = await fixture(); const original = structuredClone(f.parent);
  assert.equal(await resubmitRetainedPayment(f.tx, input), "request-new");
  assert.deepEqual(f.parent, original);
  const request = f.writes.find(write => write.model === "request")!.data;
  const payload = request.payload as Record<string, unknown>;
  assert.deepEqual(payload.advanceApplicationIds, ["reservation-original"]);
  assert.notEqual(request.currentAttemptId, f.parent.currentAttemptId);
  assert.deepEqual((payload.resubmission as Record<string, unknown>).sourceAttemptId, f.parent.currentAttemptId);
  const line = f.writes.find(write => write.model === "line")!.data;
  assert.equal(line.icRevisionId, "historical-ic");
  assert.deepEqual(line.sourceSnapshot, original.paymentLines[0].sourceSnapshot);
  assert.deepEqual(line.evidenceManifest, original.paymentLines[0].evidenceManifest);
  assert.equal(f.writes.filter(write => write.model === "actual-use").length, 1);
  assert.equal(f.writes.filter(write => write.model === "signature").length, 1);
  assert.equal(f.writes.filter(write => write.model === "submit-event").length, 1);
});

test("stale, foreign, already-resubmitted and already-paid sources fail before any write", async () => {
  for (const patch of [{ sourceVersion: 4 }, { projectId: "foreign" }, { actorId: "outsider" }]) {
    const f = await fixture(); await assert.rejects(resubmitRetainedPayment(f.tx, { ...input, ...patch })); assert.equal(f.writes.length, 0);
  }
  for (const state of ["SUBMITTED", "APPROVED", "RETURNED", "REJECTED"]) {
    const f = await fixture(); f.options.children = [{ state }];
    await assert.rejects(resubmitRetainedPayment(f.tx, input), /đã có bản trình lại/); assert.equal(f.writes.length, 0);
  }
  const paid = await fixture(); paid.options.cashCount = 1;
  await assert.rejects(resubmitRetainedPayment(paid.tx, input), /giao dịch tiền/); assert.equal(paid.writes.length, 0);
});

test("newer AC and replaced approval/attempt never substitute for original tuple", async () => {
  for (const change of ["version", "approval", "attempt"] as const) {
    const f = await fixture();
    if (change === "version") f.version.id = "newer-version";
    if (change === "approval") f.version.approvals[0].id = "newer-approval";
    if (change === "attempt") f.version.approvals[0].attemptId = "newer-attempt";
    await assert.rejects(resubmitRetainedPayment(f.tx, input), /phiên bản và lần duyệt/); assert.equal(f.writes.length, 0);
  }
});

test("conflicting AC use and changed/missing advance amounts fail before reservation handover", async () => {
  const conflict = await fixture(); conflict.options.otherUses = 1;
  await assert.rejects(resubmitRetainedPayment(conflict.tx, input), /hồ sơ khác/); assert.equal(conflict.writes.length, 0);
  for (const amount of ["119", "121", "0"]) {
    const f = await fixture(); f.options.advances[0].amount = amount;
    await assert.rejects(resubmitRetainedPayment(f.tx, input), /Phân bổ tạm ứng/); assert.equal(f.writes.length, 0);
  }
  const wrongTotal = await fixture(); wrongTotal.parent.paymentRecipients[0].totalAmount = "21";
  await assert.rejects(resubmitRetainedPayment(wrongTotal.tx, input), /Số tiền hoặc người nhận/); assert.equal(wrongTotal.writes.length, 0);
});

test("previous signature is never copied: missing or invalid fresh signature rejects", async () => {
  for (const signatureData of [null, "invalid-signature"]) {
    const f = await fixture(); await assert.rejects(resubmitRetainedPayment(f.tx, { ...input, signatureData }), /PNG/);
    assert.equal(f.writes.filter(write => write.model === "signature" || write.model === "submit-event").length, 0);
  }
  // This is an in-memory transaction-client test, not proof of PostgreSQL rollback.
});

async function vendorFixture() {
  const f = await fixture();
  const recipientKey = "SUPPLIER:supplier:bank";
  const tuple = { recipientKey, supplierId: "supplier", frozenSupplierVersionId: "supplier-v1", frozenBankVersionId: "bank-v1", accountFingerprint: "bank-fingerprint" };
  f.parent.kind = "VENDOR_PAYMENT";
  f.parent.paymentRecipients[0].recipientKey = recipientKey;
  f.parent.paymentRecipients[0].totalAmount = "100";
  f.version.line.recipientKey = recipientKey;
  Object.assign(f.parent.payload, { amount: "100", postAcVendorPayment: true, vendorSnapshots: [tuple] });
  Object.assign(f.parent.paymentLines[0], { amount: "100", recipientKey, sourceSnapshot: { invoiceId: "invoice-original", actualCostVersionId: "approved-old", approvalId: "approval-old", approvalAttemptId: "attempt-old" } });
  const bytes = Buffer.from("original invoice fixture");
  const invoice = { id: "invoice-original", projectId: "project", supplierId: "supplier", supplierVersionId: "supplier-v1", bankAccountId: "bank", bankAccountVersionId: "bank-v1", issuedAt: new Date("2026-11-05T00:00:00.000Z"), invoiceNumber: "0001", symbol: "VAT", sellerTaxCode: "0312345678", netAmount: "90", vatAmount: "10", grossAmount: "100", files: [{ name: "invoice.pdf", data: bytes, sha256: createHash("sha256").update(bytes).digest("hex") }] };
  Object.assign(f.parent.payload, { invoice: { issuedAt: "2026-11-05", invoiceNumber: invoice.invoiceNumber, symbol: invoice.symbol, sellerTaxCode: invoice.sellerTaxCode, netAmount: invoice.netAmount, vatAmount: invoice.vatAmount, grossAmount: invoice.grossAmount } });
  Object.assign(f.parent.paymentLines[0], { evidenceManifest: [{ name: "invoice.pdf", sha256: invoice.files[0].sha256 }] });
  const application = { id: "old-application", projectId: "project", invoiceId: invoice.id, invoiceActualCostId: "invoice-ac-original", paymentLineId: "old-line", amount: "100", state: "RELEASED", sourceSnapshot: { original: true }, invoice, invoiceActualCost: { stableLineId: "stable-1", actualCostVersionId: "approved-old", approvalId: "approval-old", approvalAttemptId: "attempt-old", allocatedAmount: "100" } };
  const options = { otherInvoiceUses: 0, otherAmounts: [] as { amount: string }[], bankVersion: "bank-v1", verified: true };
  Object.assign(f.tx, {
    supplier: { findFirst: async () => ({ id: "supplier", versions: [{ id: "supplier-v1", version: 1 }], bankAccounts: [{ id: "bank", versions: [{ id: options.bankVersion, version: 1, accountFingerprint: "bank-fingerprint" }] }], verifications: [] }) },
    supplierVerification: { findFirst: async () => ({ decision: options.verified ? "VERIFIED" : "REJECTED" }) },
    vendorInvoiceApplication: { findMany: async (args: { where: { requestId?: string } }) => args.where.requestId ? [application] : options.otherAmounts, count: async () => options.otherInvoiceUses, create: async ({ data }: { data: Record<string, unknown> }) => { f.writes.push({ model: "vendor-use", data }); return data; } },
    vendorInvoice: { update: async ({ data }: { data: Record<string, unknown> }) => { f.writes.push({ model: "invoice-state", data }); return data; } },
  });
  return { ...f, invoice, application, vendorOptions: options };
}

test("vendor resubmission reuses original invoice, original allocation and bytes; never creates another invoice", async () => {
  const f = await vendorFixture(); const original = JSON.stringify(f.invoice);
  await resubmitRetainedPayment(f.tx, input);
  assert.equal(JSON.stringify(f.invoice), original);
  const use = f.writes.find(write => write.model === "vendor-use")!.data;
  assert.equal(use.invoiceId, "invoice-original"); assert.equal(use.invoiceActualCostId, "invoice-ac-original");
  assert.equal(use.amount, "100"); assert.equal(f.writes.filter(write => write.model === "signature").length, 1);
});

test("vendor resubmission blocks changed bank, revoked verification, corrupt bytes, occupied invoice and exhausted AC", async () => {
  for (const condition of ["bank", "verification", "bytes", "occupied", "capacity", "allocation", "invoice", "document"] as const) {
    const f = await vendorFixture();
    if (condition === "bank") f.vendorOptions.bankVersion = "bank-v2";
    if (condition === "verification") f.vendorOptions.verified = false;
    if (condition === "bytes") f.invoice.files[0].data = Buffer.from("changed");
    if (condition === "occupied") f.vendorOptions.otherInvoiceUses = 1;
    if (condition === "capacity") f.vendorOptions.otherAmounts = [{ amount: "1" }];
    if (condition === "allocation") f.application.amount = "99";
    if (condition === "invoice") f.invoice.invoiceNumber = "changed-invoice";
    if (condition === "document") f.invoice.files[0].name = "different-file.pdf";
    await assert.rejects(resubmitRetainedPayment(f.tx, input)); assert.equal(f.writes.length, 0, condition);
  }
});

test("compatibility resubmission refuses released advance reservations and settlement locks", async () => {
  const released = await fixture(); released.options.advances[0].state = "RELEASED";
  await assert.rejects(resubmitRetainedPayment(released.tx, input), /giải phóng/); assert.equal(released.writes.length, 0);
  const locked = await fixture(); locked.options.lockCount = 1;
  await assert.rejects(resubmitRetainedPayment(locked.tx, input), /quyết toán/); assert.equal(locked.writes.length, 0);
});
