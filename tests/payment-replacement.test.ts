import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import bcrypt from "bcryptjs";
import type { PrismaClient, Prisma } from "@prisma/client";
import { executeFinance } from "../lib/costflow/service";
import { createVendorPaymentDossier, validateVendorPaymentSelection, type CreateVendorPaymentInput } from "../lib/costflow/vendorPaymentService";
import { emptyFinance } from "../lib/costflow/types";
import { calculateCost } from "../lib/costflow/money";

type Row = Record<string, unknown>;
const obj = (value: unknown): Row => value && typeof value === "object" ? value as Row : {};
const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJ1sAAAAASUVORK5CYII=";
const actor = { id: "creator", role: "ACCOUNT" };
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, expected]) => {
    if (key === "OR") return (expected as Row[]).some(item => matches(row, item));
    if (key === "AND") return (expected as Row[]).every(item => matches(row, item));
    if (expected && typeof expected === "object" && !Array.isArray(expected)) {
      const condition = obj(expected), actual = row[key];
      if ("in" in condition) return (condition.in as unknown[]).includes(actual);
      if ("notIn" in condition) return !(condition.notIn as unknown[]).includes(actual);
      if ("not" in condition) return actual !== condition.not;
      if ("some" in condition) return Array.isArray(actual) && actual.some(item => matches(obj(item), obj(condition.some)));
      if (key.includes("_") && actual === undefined) return matches(row, condition);
      return matches(obj(actual), condition);
    }
    return row[key] === expected;
  });
}

async function fixture(vendor = false) {
  const data = emptyFinance(); data.config = { managerId: "manager", accountantId: "accountant", ceoId: "ceo" };
  data.revisions = [{ id: "ic", requestId: "ic-request", number: 1, effective: true, createdBy: actor.id, poIds: [], lines: [{ id: "ic-line", description: "Căn cứ", quantity: "1", days: "1", unitPrice: "500", unit: "gói", basis: "GROSS", vatPercent: "0", cost: calculateCost({ quantity: "1", unitPrice: "500", basis: "GROSS", vatPercent: "0" }) }] }];
  const recipient = vendor ? "SUPPLIER:supplier:bank" : "USER:employee";
  const bytes = Uint8Array.from(Buffer.from("%PDF-original-invoice"));
  const invoice: Row = { id: "invoice-old", projectId: "p", supplierId: "supplier", supplierVersionId: "supplier-v1", bankAccountId: "bank", bankAccountVersionId: "bank-v1", businessKey: "0312345678|VAT|0001|2026-11-05", version: 1, invoiceNumber: "0001", symbol: "VAT", issuedAt: new Date("2026-11-05T00:00:00.000Z"), sellerTaxCode: "0312345678", netAmount: "100", vatAmount: "20", grossAmount: "120", state: "RETURNED", files: [{ format: "PDF", name: "old.pdf", mimeType: "application/pdf", byteLength: bytes.length, data: bytes, sha256: digest(bytes) }] };
  let state = {
    workspace: { projectId: "p", version: 9, data },
    requests: [{ id: "parent", projectId: "p", module: "COSTFLOW", kind: vendor ? "VENDOR_PAYMENT" : "REIMBURSEMENT", creatorId: actor.id, cashAssigneeId: actor.id, title: "Bản đã xét", state: "RETURNED", version: 5, currentAttemptId: "old-attempt", currentStep: 0, steps: [{ role: "MANAGER", assigneeId: "manager" }], payload: vendor ? { normalizedPayment: true, postAcVendorPayment: true, amount: "120" } : { revisionId: "ic", recipientKey: recipient, advance: "120", advanceLineIds: ["advance-line"], actual: "100", refund: "20", amount: "20", expenseIds: ["old-stable"] } }, { id: "funding", projectId: "p", module: "COSTFLOW", kind: "ADVANCE", state: "APPROVED", creatorId: actor.id, version: 4, payload: {} }] as Row[],
    actuals: vendor ? [] as Row[] : [{ id: "actual-old", projectId: "p", requestId: "parent", lineId: "old-line", versionId: "old-version", approvalId: "old-approval", recipientKey: recipient, amount: "100", state: "ACTIVE" }],
    advances: vendor ? [] as Row[] : [{ id: "advance-old", projectId: "p", applicationRequestId: null, advanceRequestId: "funding", advanceLineId: "advance-line", expenseId: "old-stable", recipientKey: recipient, amount: "120", state: "ACTIVE" }],
    lines: [{ id: "line-old", projectId: "p", requestId: "parent", stableKey: "old-key", description: "Nguồn cũ", amount: vendor ? "120" : "20", icRevisionId: "ic", icLineId: "ic-line", recipientKey: recipient, position: 0, evidenceManifest: [], sourceSnapshot: {} }, { id: "advance-line", projectId: "p", requestId: "funding", recipientKey: "USER:employee", amount: "200" }] as Row[],
    recipients: [{ id: "recipient-old", projectId: "p", requestId: "parent", recipientKey: recipient, totalAmount: vendor ? "120" : "20" }] as Row[],
    invoices: vendor ? [invoice] : [] as Row[],
    invoiceCosts: vendor ? [{ id: "invoice-ac-old", invoiceId: invoice.id, projectId: "p", stableLineId: "old-stable", actualCostVersionId: "old-version", approvalId: "old-approval", approvalAttemptId: "old-dd", allocatedAmount: "120" }] : [] as Row[],
    invoiceApps: vendor ? [{ id: "invoice-use-old", invoiceId: invoice.id, invoiceActualCostId: "invoice-ac-old", projectId: "p", requestId: "parent", paymentLineId: "line-old", amount: "120", state: "RELEASED" }] : [] as Row[],
    signatures: [{ id: "signature-old", requestId: "parent", role: "CREATOR", version: 1, eventHash: "old-signing-evidence" }] as Row[],
    signingLifecycle: [] as Row[], signingCommands: [] as Row[], events: [] as Row[], decisions: [] as Row[], history: [] as Row[], locks: [] as Row[],
    cash: [{ id: "cash-original", projectId: "p", requestId: "funding", recipientKey: "USER:employee", direction: "OUT", amount: "200" }] as Row[],
    pinHash: await bcrypt.hash("246810", 4), casConflict: false,
  };
  const trace = { transactions: 0, isolation: "" };
  const model = (collection: keyof typeof state, decorate: (value: Row) => Row = value => value) => {
    const rows = () => state[collection] as Row[];
    const find = (args: Row = {}) => {
      const found = rows().map(decorate).filter(row => matches(row, obj(args.where)));
      if (obj(args.orderBy).version === "desc") found.sort((a, b) => Number(b.version) - Number(a.version));
      return found;
    };
    const apply = (record: Row, values: Row) => { for (const [key, value] of Object.entries(values)) record[key] = value && typeof value === "object" && "increment" in value ? Number(record[key]) + Number(obj(value).increment) : value; return record; };
    return {
      findMany: async (args: Row = {}) => find(args), findFirst: async (args: Row = {}) => find(args)[0] ?? null,
      findUnique: async (args: Row = {}) => find(args)[0] ?? null,
      findUniqueOrThrow: async (args: Row = {}) => { const value = find(args)[0]; if (!value) throw new Error("Missing fixture record"); return value; },
      count: async (args: Row = {}) => find(args).length,
      create: async ({ data: values }: { data: Row }) => { const record: Row = { id: `${collection}-${rows().length + 1}`, version: 1, state: "ACTIVE", ...(collection === "requests" ? { currentStep: 0 } : {}), ...values }; if (collection === "invoices") record.files = obj(record.files).create; rows().push(record); return decorate(record); },
      updateMany: async ({ where, data: values }: { where: Row; data: Row }) => { const ids = find({ where }).map(row => row.id); rows().filter(row => ids.includes(row.id)).forEach(row => apply(row, values)); return { count: ids.length }; },
      update: async ({ where, data: values }: { where: Row; data: Row }) => { const id = find({ where })[0]?.id; const record = rows().find(row => row.id === id); if (!record) throw new Error("Stale fixture record"); return decorate(apply(record, values)); },
      deleteMany: async ({ where }: { where: Row }) => { if (collection === "advances") throw new Error("Reservation history must never be deleted"); const removed = find({ where }).map(row => row.id); const list = rows(); for (let index = list.length - 1; index >= 0; index--) if (removed.includes(list[index].id)) list.splice(index, 1); return { count: removed.length }; },
    };
  };
  const withActual = (row: Row) => ({ ...row, request: state.requests.find(request => request.id === row.requestId), settlementLocks: state.locks.filter(lock => lock.actualCostApplicationId === row.id) });
  const withRequest = (row: Row) => ({ ...row, paymentLines: state.lines.filter(line => line.requestId === row.id), paymentRecipients: state.recipients.filter(recipientRow => recipientRow.requestId === row.id), actualCostApplications: state.actuals.filter(actual => actual.requestId === row.id).map(withActual) });
  const tx = {
    project: { findUnique: async () => ({ ownerId: actor.id, members: [{ userId: actor.id }, { userId: "employee" }] }) },
    user: { findFirst: async ({ where }: { where: Row }) => ({ id: where.id, role: "ACCOUNT", name: "Fixture person", managerId: "manager", signaturePinHash: state.pinHash }), findUnique: async () => ({ name: "Employee", role: "ACCOUNT" }), count: async ({ where }: { where: Row }) => (obj(where.id).in as string[]).length },
    costFlowWorkspace: { findUnique: async () => state.workspace, updateMany: async ({ where, data: values }: { where: Row; data: Row }) => { if (state.casConflict || where.version !== state.workspace.version) return { count: 0 }; state.workspace.version++; if (values.data) state.workspace.data = values.data as typeof data; return { count: 1 }; } },
    workflowRequest: model("requests", withRequest),
    actualCostApplication: model("actuals", withActual),
    advanceApplication: model("advances", row => ({ ...row, settlementLocks: state.locks.filter(lock => lock.advanceApplicationId === row.id) })),
    costFlowCash: model("cash"),
    paymentRequestLine: model("lines", row => ({ ...row, request: state.requests.find(request => request.id === row.requestId), cashAllocations: row.id === "advance-line" ? [{ amount: "200" }] : [], advanceApplications: state.advances.filter(use => use.advanceLineId === row.id && use.state === "ACTIVE") })),
    paymentRecipientSnapshot: model("recipients"), paymentLineDiscussion: { deleteMany: async () => ({ count: 0 }) },
    actualCostLine: { findMany: async () => [{ id: "new-line", projectId: "p", stableLineId: "new-stable", recipientKey: recipient, versions: [{ id: "new-version", amount: "140", fundingSource: "EMPLOYEE_ADVANCE", approvals: [{ id: "new-approval", attemptId: "new-dd", action: "APPROVED" }] }] }], findUniqueOrThrow: async () => ({ icRevisionId: "ic", icLineId: "ic-line" }) },
    actualCostVersion: { findMany: async () => [{ id: "new-version", projectId: "p", lineId: "new-line", state: "APPROVED", amount: "200", description: "Nguồn mới", fundingSource: "VENDOR_PAYMENT", line: { stableLineId: "new-stable", recipientKey: recipient, sourceKind: "IC_LINKED", icRevisionId: "ic", icLineId: "ic-line" }, approvals: [{ id: "new-approval", attemptId: "new-dd", action: "APPROVED" }] }] },
    supplier: { findFirst: async () => ({ id: "supplier", versions: [{ id: "supplier-v1", version: 1, legalName: "Fixture supplier", taxCode: "0312345678" }], bankAccounts: [{ id: "bank", versions: [{ id: "bank-v1", version: 1, accountFingerprint: "fingerprint", accountLast4: "1234" }] }], verifications: [] }) },
    supplierVerification: { findFirst: async () => ({ id: "verification", decision: "VERIFIED" }) },
    vendorInvoice: model("invoices", row => ({ ...row, applications: state.invoiceApps.filter(use => use.invoiceId === row.id) })),
    vendorInvoiceActualCost: model("invoiceCosts", row => ({ ...row, applications: state.invoiceApps.filter(use => use.invoiceActualCostId === row.id) })),
    vendorInvoiceApplication: model("invoiceApps", row => ({ ...row, invoice: state.invoices.find(invoiceRow => invoiceRow.id === row.invoiceId), invoiceActualCost: state.invoiceCosts.find(cost => cost.id === row.invoiceActualCostId) })),
    settlementLock: model("locks"), workflowSigningLifecycle: model("signingLifecycle"), workflowSigningCommand: model("signingCommands"), workflowSigningEvent: model("signatures"), workflowApprovalEvent: model("events"), workflowDecision: model("decisions"), costFlowHistory: model("history"),
  } as unknown as Prisma.TransactionClient;
  const client = { $transaction: async (callback: (value: Prisma.TransactionClient) => Promise<unknown>, options: { isolationLevel: string }) => { trace.transactions++; trace.isolation = options.isolationLevel; const before = structuredClone(state); try { return await callback(tx); } catch (error) { state = before; throw error; } } } as unknown as PrismaClient;
  const form = new FormData();
  for (const [key, value] of Object.entries({ command: "CREATE_REQUEST", kind: "REIMBURSEMENT", parentRequestId: "parent", sourceVersion: "5", title: "Bản thay thế", explanation: "Đã chọn lại nguồn và số tiền", recipientKey: recipient, revisionId: "ic", acLineRefs: JSON.stringify([{ stableLineId: "new-stable", versionId: "new-version", approvalEventId: "new-approval", approvalAttemptId: "new-dd" }]), selectedAdvances: JSON.stringify([{ advanceLineId: "advance-line", selectedAmount: "100" }]), signatureData: png, signaturePin: "246810" })) form.set(key, value);
  const newBytes = Uint8Array.from(Buffer.from("%PDF-new-invoice"));
  const vendorInput: CreateVendorPaymentInput = { projectId: "p", expectedVersion: 9, supplierVersionId: "supplier-v1", bankVersionId: "bank-v1", title: "ĐNTT thay thế", recipientKey: recipient, parentRequestId: "parent", sourceVersion: 5, explanation: "Đã sửa phân bổ và hóa đơn", invoice: { invoiceNumber: "0001", symbol: "VAT", issuedAt: "2026-11-05", sellerTaxCode: "0312345678", netAmount: "120", vatAmount: "20", grossAmount: "140" }, files: [{ name: "new.pdf", mimeType: "application/pdf", size: newBytes.length, data: newBytes }], selections: [{ stableLineId: "new-stable", versionId: "new-version", approvalId: "new-approval", approvalAttemptId: "new-dd", amount: "140" }], idempotencyKey: "replacement-1", signatureData: png, signaturePin: "246810" };
  return { client, tx, form, vendorInput, trace, get state() { return state; } };
}

async function withClient<T>(client: PrismaClient, action: () => Promise<T>) {
  const global = globalThis as unknown as { prisma?: PrismaClient };
  const previous = global.prisma; global.prisma = client;
  try { return await action(); } finally { if (previous) global.prisma = previous; else delete global.prisma; }
}

test("editable reimbursement replaces AC/advance amounts, keeps old allocation IDs and records fresh ownership/signing", async () => {
  const f = await fixture(); const parent = structuredClone(f.state.requests[0]);
  const result = await withClient(f.client, () => executeFinance("p", 9, actor, f.form, null));
  const next = f.state.requests.find(request => request.id === result.requestId)!;
  assert.deepEqual(f.state.requests[0], parent);
  assert.equal(next.parentId, "parent"); assert.equal(next.state, "SUBMITTED"); assert.notEqual(next.currentAttemptId, "old-attempt");
  const payload = obj(next.payload); assert.equal(payload.amount, "40"); assert.equal(payload.advance, "100");
  assert.deepEqual(obj(payload.replacement).advanceApplications, [{ id: "advance-old", advanceRequestId: "funding", advanceLineId: "advance-line", amount: "120" }]);
  assert.equal(f.state.advances[0].id, "advance-old"); assert.equal(f.state.advances[0].state, "RELEASED"); assert.equal(f.state.advances[0].amount, "120");
  assert.equal(f.state.advances[1].applicationRequestId, next.id); assert.equal(f.state.advances[1].state, "ACTIVE"); assert.equal(f.state.advances[1].amount, "100");
  assert.equal(f.state.actuals[0].state, "RELEASED"); assert.equal(f.state.actuals[1].versionId, "new-version");
  assert.equal(f.state.signatures.length, 2); assert.equal(f.state.cash.length, 1); assert.equal(f.trace.isolation, "Serializable");
});

test("failed signing/CAS and exhausted advances do not leave released sources or a partial successor in the transaction harness", async () => {
  for (const failure of ["signature", "cas", "amount"] as const) {
    const f = await fixture();
    if (failure === "signature") f.form.set("signatureData", "invalid");
    if (failure === "cas") f.state.casConflict = true;
    if (failure === "amount") f.form.set("selectedAdvances", JSON.stringify([{ advanceLineId: "advance-line", selectedAmount: "201" }]));
    const before = structuredClone(f.state);
    await assert.rejects(withClient(f.client, () => executeFinance("p", 9, actor, f.form, null)));
    assert.deepEqual(f.state, before, failure);
  }
});

test("stale/foreign/locked/repeated source replacements fail closed and never delete reservations", async () => {
  for (const failure of ["stale", "foreign", "locked", "duplicate"] as const) {
    const f = await fixture();
    if (failure === "stale") f.form.set("sourceVersion", "4");
    if (failure === "foreign") f.state.requests[0].creatorId = "other-creator";
    if (failure === "locked") f.state.locks.push({ id: "lock", projectId: "p", advanceApplicationId: "advance-old" });
    if (failure === "duplicate") f.state.requests.push({ id: "existing-successor", parentId: "parent", projectId: "p", kind: "REIMBURSEMENT", creatorId: actor.id, state: "SUBMITTED" });
    const before = structuredClone(f.state);
    await assert.rejects(withClient(f.client, () => executeFinance("p", 9, actor, f.form, null)));
    assert.deepEqual(f.state, before, failure);
  }
});

test("vendor correction appends an invoice version/file and linked request; exact replay returns the same durable identity", async () => {
  const f = await fixture(true); const original = JSON.stringify(f.state.invoices[0]);
  const created = await withClient(f.client, () => createVendorPaymentDossier(actor, f.vendorInput));
  assert.equal(f.state.invoices.length, 2); assert.equal(JSON.stringify(f.state.invoices[0]), original);
  assert.equal(f.state.invoices[1].version, 2); assert.equal(f.state.invoices[1].supersedesId, "invoice-old");
  assert.equal(f.state.invoiceApps[0].id, "invoice-use-old"); assert.equal(f.state.invoiceApps[0].state, "RELEASED");
  assert.equal(f.state.invoiceApps[1].state, "ACTIVE"); assert.equal(f.state.invoiceApps[1].amount, "140");
  assert.equal(f.state.requests.find(request => request.id === created.requestId)?.parentId, "parent");
  const beforeReplay = structuredClone(f.state);
  assert.deepEqual(await withClient(f.client, () => createVendorPaymentDossier(actor, f.vendorInput)), { requestId: created.requestId, idempotent: true });
  assert.deepEqual(f.state, beforeReplay);
  await assert.rejects(withClient(f.client, () => createVendorPaymentDossier(actor, { ...f.vendorInput, title: "Different content" })), /nội dung khác/);
  assert.deepEqual(f.state, beforeReplay);
});

test("vendor failed signature, changed metadata without new files and stale source roll back the complete replacement", async () => {
  for (const failure of ["signature", "files", "stale", "cas"] as const) {
    const f = await fixture(true);
    if (failure === "signature") f.vendorInput.signatureData = "invalid";
    if (failure === "files") { f.vendorInput.files = []; f.vendorInput.retainSourceFiles = true; }
    if (failure === "stale") f.vendorInput.sourceVersion = 4;
    if (failure === "cas") f.state.casConflict = true;
    const before = structuredClone(f.state);
    await assert.rejects(withClient(f.client, () => createVendorPaymentDossier(actor, f.vendorInput)));
    assert.deepEqual(f.state, before, failure);
  }
});

test("unchanged vendor files and allocation reuse their exact invoice identities; a correction draft is submitted in place", async () => {
  const f = await fixture(true);
  f.state.requests.push({ id: "linked-draft", projectId: "p", module: "COSTFLOW", kind: "VENDOR_PAYMENT", creatorId: actor.id, parentId: "parent", state: "DRAFT", version: 0, payload: {} });
  f.state.lines.push({ id: "draft-copy", requestId: "linked-draft", projectId: "p" });
  f.vendorInput.files = []; f.vendorInput.retainSourceFiles = true;
  f.vendorInput.invoice = { ...f.vendorInput.invoice, netAmount: "100", vatAmount: "20", grossAmount: "120" };
  f.vendorInput.selections = [{ stableLineId: "old-stable", versionId: "old-version", approvalId: "old-approval", approvalAttemptId: "old-dd", amount: "120" }];
  Object.assign(f.tx.actualCostVersion, { findMany: async () => [{ id: "old-version", projectId: "p", lineId: "old-line", state: "APPROVED", amount: "200", description: "Nguồn cũ", fundingSource: "VENDOR_PAYMENT", line: { stableLineId: "old-stable", recipientKey: f.vendorInput.recipientKey, sourceKind: "IC_LINKED", icRevisionId: "ic", icLineId: "ic-line" }, approvals: [{ id: "old-approval", attemptId: "old-dd", action: "APPROVED" }] }] });
  const oldFiles = JSON.stringify(f.state.invoices[0].files);
  const created = await withClient(f.client, () => createVendorPaymentDossier(actor, f.vendorInput));
  assert.equal(created.requestId, "linked-draft"); assert.equal(f.state.requests.length, 3);
  assert.equal(f.state.invoices.length, 1); assert.equal(f.state.invoiceCosts.length, 1);
  assert.equal(f.state.invoiceApps[1].invoiceId, "invoice-old"); assert.equal(f.state.invoiceApps[1].invoiceActualCostId, "invoice-ac-old");
  assert.equal(JSON.stringify(f.state.invoices[0].files), oldFiles);
  assert.ok(f.state.lines.some(line => line.id === "line-old")); assert.equal(f.state.lines.some(line => line.id === "draft-copy"), false);
  assert.equal(f.state.requests.find(request => request.id === "linked-draft")?.version, 1);
});

test("withdrawing the successor releases its reservations without deleting either generation", async () => {
  const f = await fixture();
  const result = await withClient(f.client, () => executeFinance("p", 9, actor, f.form, null));
  const next = f.state.requests.find(request => request.id === result.requestId)!;
  const withdraw = new FormData();
  for (const [key, value] of Object.entries({ command: "DECIDE", requestId: String(next.id), module: "COSTFLOW", attemptId: String(next.currentAttemptId), stepIndex: "0", submittedVersion: "1", decision: "WITHDRAW", reason: "Cần điều chỉnh tiếp" })) withdraw.set(key, value);
  await withClient(f.client, () => executeFinance("p", 10, actor, withdraw, null));
  assert.equal(f.state.advances.length, 2); assert.deepEqual(f.state.advances.map(row => row.state), ["RELEASED", "RELEASED"]);
  assert.deepEqual(f.state.advances.map(row => row.amount), ["120", "100"]);
  assert.equal(f.state.requests.find(request => request.id === next.id)?.state, "WITHDRAWN");
});

test("two approved versions of one stable AC cannot be billed twice in the same invoice", () => {
  const line = { projectId: "p", stableLineId: "one-occurrence", versionId: "v1", approvalId: "a1", approvalAttemptId: "dd1", fundingSource: "VENDOR_PAYMENT", recipientKey: "SUPPLIER:supplier:bank", approvedAmount: "100", alreadyApplied: "0", amount: "100", sourceKind: "IC_LINKED" };
  assert.throws(() => validateVendorPaymentSelection({ projectId: "p", recipientKey: line.recipientKey, invoiceGross: "200", lines: [line, { ...line, versionId: "v2", approvalId: "a2" }] }), /một phiên bản/);
});

// All writes above target an in-memory transaction client. These tests are not
// evidence of PostgreSQL rollback, two-tab concurrency or an applied migration.

test("reimbursement submits its existing linked draft without creating a second successor", async () => {
  const f = await fixture();
  f.state.requests.push({ id: "linked-draft", parentId: "parent", projectId: "p", module: "COSTFLOW", kind: "REIMBURSEMENT", creatorId: actor.id, version: 2, state: "DRAFT" });
  const result = await withClient(f.client, () => executeFinance("p", 9, actor, f.form, null));
  assert.equal(result.requestId, "linked-draft");
  assert.equal(f.state.requests.filter(request => request.parentId === "parent").length, 1);
  assert.equal(f.state.requests.find(request => request.id === "linked-draft")!.version, 3);
  assert.equal(f.state.advances.find(use => use.state === "ACTIVE")!.applicationRequestId, "linked-draft");
});
