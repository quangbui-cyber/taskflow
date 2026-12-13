import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { PrismaClient, Prisma } from "@prisma/client";

const DATABASE = "postgresql://postgres@127.0.0.1:55439/taskflow";
const AUDIT3 = "cmw08mf5q0003v3ccyxgkdzap";
const enabled = process.env.COSTFLOW_PHASE16_ROLLBACK_PROBES === "1";
function requirePinnedDatabase(value: string | undefined) {
  assert.equal(value, DATABASE, "Use only the existing pinned taskflow database without schema overrides");
  return value;
}

test("Phase16 PostgreSQL guard refuses other databases, credentials and schema overrides", () => {
  assert.equal(requirePinnedDatabase(DATABASE), DATABASE);
  for (const value of [undefined, DATABASE.replace("taskflow", "costflow_test"), `${DATABASE}?schema=probe`, DATABASE.replace("55439", "5432"), DATABASE.replace("postgres@", "postgres:password@")]) {
    assert.throws(() => requirePinnedDatabase(value));
  }
});

test("Phase16 PostgreSQL payment history and constraints survive controlled rollback", { skip: !enabled }, async t => {
  const client = new PrismaClient({ datasources: { db: { url: requirePinnedDatabase(process.env.DATABASE_URL) } } });
  const prefix = `phase16-rollback-${randomUUID()}`;
  const controlledRollback = new Error("Expected final rollback: never commit these fixtures");
  const footprint = async () => ({
    requests: await client.workflowRequest.count({ where: { projectId: AUDIT3 } }),
    advances: await client.advanceApplication.count({ where: { projectId: AUDIT3 } }),
    invoices: await client.vendorInvoice.count({ where: { projectId: AUDIT3 } }),
    files: await client.vendorInvoiceFile.count({ where: { invoice: { projectId: AUDIT3 } } }),
    suppliers: await client.supplier.count(),
    supplierVersions: await client.supplierVersion.count(),
    bankAccounts: await client.supplierBankAccount.count(),
    bankVersions: await client.supplierBankAccountVersion.count(),
    workspace: await client.costFlowWorkspace.findUniqueOrThrow({ where: { projectId: AUDIT3 }, select: { version: true, data: true } }),
    audit2: await client.costFlowWorkspace.findUniqueOrThrow({ where: { projectId: "cmvzac06h000hv3kss9yftwg1" }, select: { version: true, data: true } }),
  });
  let baseline: Awaited<ReturnType<typeof footprint>> | undefined;
  try {
    const admin = await client.user.findUniqueOrThrow({ where: { email: "admin@mycreative.vn" }, select: { id: true, role: true, isActive: true } });
    assert.equal(admin.role, "ADMIN"); assert.equal(admin.isActive, true);
    const project = await client.project.findUniqueOrThrow({ where: { id: AUDIT3 }, select: { name: true } });
    assert.match(project.name, /AUDIT UI CostFlow 3/);
    const before = await footprint();
    baseline = before;
    await assert.rejects(client.$transaction(async tx => {
      // Recover only the expected constraint failure. Savepoint names are constants.
      const violates = async (operation: () => Promise<unknown>, constraint: string) => {
        await tx.$executeRawUnsafe("SAVEPOINT phase16_constraint");
        let failure: unknown;
        try { await operation(); } catch (error) { failure = error; }
        await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT phase16_constraint");
        await tx.$executeRawUnsafe("RELEASE SAVEPOINT phase16_constraint");
        assert.ok(failure, `${constraint} must reject the write`);
        // Prisma's raw-query adapter omits unique constraint names, but preserves
        // PostgreSQL SQLSTATE and the exact conflicting key columns.
        const meta = (failure as Prisma.PrismaClientKnownRequestError).meta;
        if (constraint === "VendorInvoice_active_businessKey_key" || constraint === "VendorInvoice_businessKey_version_key") {
          assert.equal(meta?.code, "23505");
          assert.match(String(meta?.message), constraint === "VendorInvoice_active_businessKey_key" ? /Key \("businessKey"\)=/ : /Key \("businessKey", version\)=/);
        } else assert.match(String(failure), new RegExp(constraint));
      };
      const request = async (suffix: string, kind: string, parentId?: string) => tx.workflowRequest.create({ data: {
        id: `${prefix}-${suffix}`, projectId: AUDIT3, module: "COSTFLOW", kind,
        title: `${prefix} persistence probe`, creatorId: admin.id, cashAssigneeId: admin.id,
        state: "DRAFT", parentId, steps: [], payload: { syntheticRollbackProbe: true },
      } });
      const funding = await request("funding", "ADVANCE");
      const original = await request("original", "REIMBURSEMENT");
      const successor = await request("successor", "REIMBURSEMENT", original.id);
      const recipientKey = `USER:${admin.id}`;
      await tx.paymentRecipientSnapshot.create({ data: { projectId: AUDIT3, requestId: funding.id, recipientKey, recipientType: "EMPLOYEE", displayName: "Rollback probe", totalAmount: "200" } });
      const line = await tx.paymentRequestLine.create({ data: { projectId: AUDIT3, requestId: funding.id, stableKey: prefix, position: 0, description: "Rollback source only", amount: "200", icRevisionId: prefix, icLineId: prefix, sourceSnapshot: {}, recipientKey, evidenceManifest: [] } });
      const old = await tx.advanceApplication.create({ data: { projectId: AUDIT3, advanceRequestId: funding.id, advanceLineId: line.id, expenseId: `AC_SET:${original.id}`, recipientKey, amount: "120", createdBy: admin.id, applicationRequestId: original.id } });
      await t.test("releasing and replacing preserves original reservation identity and exact owner", async () => {
        await tx.advanceApplication.update({ where: { id: old.id }, data: { state: "RELEASED", releasedAt: new Date(), releasedById: admin.id } });
        const next = await tx.advanceApplication.create({ data: { projectId: AUDIT3, advanceRequestId: funding.id, advanceLineId: line.id, expenseId: `AC_SET:${successor.id}`, recipientKey, amount: "100", createdBy: admin.id, applicationRequestId: successor.id } });
        const history = await tx.advanceApplication.findUniqueOrThrow({ where: { id: old.id } });
        assert.equal(history.amount, "120"); assert.equal(history.applicationRequestId, original.id); assert.equal(history.state, "RELEASED");
        const active = await tx.advanceApplication.findMany({ where: { advanceLineId: line.id, state: "ACTIVE" } });
        assert.deepEqual(active.map(row => [row.id, row.amount, row.applicationRequestId]), [[next.id, "100", successor.id]]);
      });
      await t.test("PostgreSQL rejects invalid reservation state and missing owner", async () => {
        await violates(() => tx.$executeRaw`UPDATE "AdvanceApplication" SET state='INVALID' WHERE id=${old.id}`, "AdvanceApplication_state_check");
        await violates(() => tx.$executeRaw`UPDATE "AdvanceApplication" SET "applicationRequestId"=${prefix} WHERE id=${old.id}`, "AdvanceApplication_applicationRequestId_fkey");
      });
      // These compound foreign keys are defined by SQL migrations, not Prisma relations.
      const supplier = await tx.supplier.create({ data: { dedupeKey: prefix } });
      const supplierVersion = await tx.supplierVersion.create({ data: { supplierId: supplier.id, version: 1, legalName: prefix, normalizedName: prefix, createdById: admin.id } });
      const bank = await tx.supplierBankAccount.create({ data: { supplierId: supplier.id } });
      const bankVersion = await tx.supplierBankAccountVersion.create({ data: { supplierId: supplier.id, bankAccountId: bank.id, version: 1, bankName: "Synthetic rollback probe", accountHolder: prefix, accountNumber: "0000000000", accountLast4: "0000", accountFingerprint: prefix, createdById: admin.id } });
      const invoiceData = { projectId: AUDIT3, supplierId: supplier.id, supplierVersionId: supplierVersion.id, bankAccountId: bank.id, bankAccountVersionId: bankVersion.id, businessKey: prefix, invoiceNumber: prefix, symbol: "PROBE", issuedAt: new Date("2026-11-06T00:00:00Z"), sellerTaxCode: "PROBE", netAmount: "100", vatAmount: "8", grossAmount: "108", sourceSnapshot: { syntheticRollbackProbe: true }, createdById: admin.id };
      const bytes = Buffer.from("<invoice>rollback probe</invoice>");
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const invoice = await tx.vendorInvoice.create({ data: { ...invoiceData, version: 1, state: "RETURNED", files: { create: { format: "XML", name: "rollback-probe.xml", mimeType: "application/xml", byteLength: bytes.length, data: bytes, sha256, metadataHash: sha256, createdById: admin.id } } }, include: { files: true } });
      const replacement = await tx.vendorInvoice.create({ data: { ...invoiceData, version: 2, state: "SUBMITTED", supersedesId: invoice.id } });
      await t.test("invoice versions retain original file bytes and enforce one live business identity", async () => {
        assert.equal(replacement.supersedesId, invoice.id);
        const retained = await tx.vendorInvoiceFile.findUniqueOrThrow({ where: { id: invoice.files[0].id } });
        assert.deepEqual(Buffer.from(retained.data), bytes); assert.equal(retained.sha256, sha256);
        await violates(() => tx.$executeRaw`UPDATE "VendorInvoice" SET state='APPROVED' WHERE id=${invoice.id}`, "VendorInvoice_active_businessKey_key");
        await violates(() => tx.$executeRaw`UPDATE "VendorInvoice" SET version=1 WHERE id=${replacement.id}`, "VendorInvoice_businessKey_version_key");
        await violates(() => tx.$executeRaw`UPDATE "VendorInvoice" SET version=0 WHERE id=${replacement.id}`, "VendorInvoice_version_check");
        await violates(() => tx.$executeRaw`UPDATE "VendorInvoice" SET "supersedesId"=${prefix} WHERE id=${replacement.id}`, "VendorInvoice_supersedesId_fkey");
      });
      throw controlledRollback;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30000 }), error => error === controlledRollback);
    await t.test("controlled failure rolls back every tagged row and preserves project workspaces", async () => {
      assert.deepEqual(await footprint(), before);
      assert.equal(await client.workflowRequest.count({ where: { id: { startsWith: prefix } } }), 0);
      assert.equal(await client.vendorInvoice.count({ where: { businessKey: prefix } }), 0);
    });
  } finally {
    try { if (baseline) assert.deepEqual(await footprint(), baseline, "Even an unexpected probe failure must leave no fixture changes"); }
    finally { await client.$disconnect(); }
  }
});
