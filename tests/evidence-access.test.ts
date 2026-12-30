import assert from "node:assert/strict";
import test from "node:test";
import {
  canAccessEvidenceViaWorkflowRequests,
  extractWorkspaceAccountantId,
  hasProjectFullEvidenceAccess,
  isAssignedToWorkflowRequest,
  requestReferencesEvidence,
} from "../lib/costflow/evidenceAccess";
import { previewMime, requestEvidenceIds } from "../lib/costflow/icEvidence";
import {
  EVIDENCE_DOCX_MIME_TYPE,
  EVIDENCE_GOOGLE_DOC_MIME_TYPE,
  loadProjectFileBytesForEvidence,
} from "../lib/costflow/projectFileEvidence";

test("project Accountant configured in CostFlowWorkspace gets full evidence read access even outside ProjectMember", () => {
  const workspaceData = { config: { accountantId: "accountant-1" } };
  assert.equal(extractWorkspaceAccountantId(workspaceData), "accountant-1");

  assert.equal(
    hasProjectFullEvidenceAccess({
      actorId: "accountant-1",
      role: "MEMBER",
      isMember: false,
      isDd: false,
      workspaceData,
    }),
    true,
  );

  assert.equal(
    hasProjectFullEvidenceAccess({
      actorId: "unrelated-user",
      role: "MEMBER",
      isMember: false,
      isDd: false,
      workspaceData,
    }),
    false,
  );

  assert.equal(
    hasProjectFullEvidenceAccess({
      actorId: "admin-1",
      role: "ADMIN",
      isMember: false,
      isDd: false,
      workspaceData: null,
    }),
    true,
  );
});

test("external approvers and readers can access IC, IC supplement, multi-line advance, post-AC payment, cash and settlement evidence", () => {
  const managerStepRequest = {
    id: "req-1",
    creatorId: "creator-1",
    cashAssigneeId: "cashier-1",
    steps: [{ role: "MANAGER", assigneeId: "manager-1" }, { role: "CEO", assigneeId: "ceo-1" }],
    hasReaderGrant: false,
  };

  assert.equal(isAssignedToWorkflowRequest(managerStepRequest, "manager-1"), true);
  assert.equal(isAssignedToWorkflowRequest(managerStepRequest, "ceo-1"), true);
  assert.equal(isAssignedToWorkflowRequest(managerStepRequest, "cashier-1"), true);
  assert.equal(isAssignedToWorkflowRequest(managerStepRequest, "outsider-1"), false);
  assert.equal(
    isAssignedToWorkflowRequest({ ...managerStepRequest, hasReaderGrant: true }, "reader-1"),
    true,
  );

  // 1. IC line evidence (requestId on CostFlowEvidence is null)
  assert.equal(
    requestReferencesEvidence({
      evidenceId: "ev-ic-1",
      evidenceRequestId: null,
      request: {
        ...managerStepRequest,
        payload: { lines: [{ id: "line-1", evidenceIds: ["ev-ic-1"] }] },
      },
    }),
    true,
  );

  // 2. IC supplement stored in CostFlowWorkspace.data.evidenceSupplements
  assert.equal(
    requestReferencesEvidence({
      evidenceId: "ev-supp-1",
      evidenceRequestId: null,
      request: managerStepRequest,
      workspaceData: {
        evidenceSupplements: [{ id: "sup-1", requestId: "req-1", evidenceIds: ["ev-supp-1"] }],
      },
    }),
    true,
  );

  // 3. Multi-line ĐNTU (PaymentRequestLine.evidenceManifest)
  assert.equal(
    requestReferencesEvidence({
      evidenceId: "ev-dntu-1",
      evidenceRequestId: null,
      request: {
        ...managerStepRequest,
        paymentLines: [{ evidenceManifest: [{ id: "ev-dntu-1", name: "quote.pdf" }] }],
      },
    }),
    true,
  );

  // 4. Post-AC ĐNTT historical IC links (payload.actualCostManifest[].icEvidenceIds)
  assert.equal(
    requestReferencesEvidence({
      evidenceId: "ev-hist-ic-1",
      evidenceRequestId: null,
      request: {
        ...managerStepRequest,
        payload: { actualCostManifest: [{ actualCostLineId: "ac-1", icEvidenceIds: ["ev-hist-ic-1"] }] },
      },
    }),
    true,
  );

  // 5. Settlement dossier, cash receipt, AC application & AC sheet workflow links
  for (const flag of [
    "hasSettlementEvidence",
    "hasCashEvidence",
    "hasActualCostApplicationEvidence",
    "hasActualCostSheetEvidence",
  ] as const) {
    assert.equal(
      canAccessEvidenceViaWorkflowRequests({
        actorId: "ceo-1",
        evidenceId: "ev-linked-1",
        evidenceRequestId: null,
        requests: [{ ...managerStepRequest, [flag]: true }],
      }),
      true,
      `expected access via ${flag}`,
    );
  }

  // Negative check: assigned to req-1, but evidence belongs only to req-2 where actor is NOT assigned
  assert.equal(
    canAccessEvidenceViaWorkflowRequests({
      actorId: "manager-1",
      evidenceId: "ev-other-req",
      evidenceRequestId: null,
      requests: [
        managerStepRequest,
        {
          id: "req-2",
          creatorId: "creator-2",
          cashAssigneeId: "cashier-2",
          steps: [{ role: "MANAGER", assigneeId: "other-manager" }],
          payload: { evidenceIds: ["ev-other-req"] },
        },
      ],
    }),
    false,
  );

  assert.deepEqual(
    requestEvidenceIds(
      [
        {
          id: "req-post-ac",
          payload: {
            beneficiaryProofId: "proof-1",
            actualCostManifest: [{ actualCostVersionId: "acv-1", icEvidenceIds: ["ic-hist-1"] }],
          },
        },
      ],
      [],
    ),
    ["proof-1", "ic-hist-1"],
  );
});

test("previewMime validates PDF, PNG, JPEG and WebP magic bytes and blocks MIME spoofing", () => {
  const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00]);
  const webp = new Uint8Array([
    0x52, 0x49, 0x46, 0x46, // RIFF
    0x24, 0x00, 0x00, 0x00, // size
    0x57, 0x45, 0x42, 0x50, // WEBP
    0x56, 0x50, 0x38, 0x20, // VP8 
  ]);

  assert.equal(previewMime("application/pdf", pdf), "application/pdf");
  assert.equal(previewMime("image/png", png), "image/png");
  assert.equal(previewMime("image/jpeg", jpeg), "image/jpeg");
  assert.equal(previewMime("image/webp", webp), "image/webp");

  // Spoofed or unsupported payloads fail closed
  assert.equal(previewMime("image/webp", new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45])), null);
  assert.equal(previewMime("application/pdf", new TextEncoder().encode("<script>alert(1)</script>")), null);
  assert.equal(previewMime("text/html", pdf), null);
});

test("loadProjectFileBytesForEvidence snapshots inline PostgreSQL bytes and Google Shared Drive files <= 4 MiB", async () => {
  const inlinePdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]);
  const fromDb = await loadProjectFileBytesForEvidence({
    id: "pf-1",
    name: "Bao gia.pdf",
    mimeType: "application/pdf",
    size: inlinePdf.byteLength,
    data: inlinePdf,
    driveFileId: null,
  });
  assert.equal(fromDb.name, "Bao gia.pdf");
  assert.equal(fromDb.mimeType, "application/pdf");
  assert.deepEqual(fromDb.data, inlinePdf);

  const fromDrive = await loadProjectFileBytesForEvidence(
    {
      id: "pf-drive-1",
      name: "PO-khach-hang.pdf",
      mimeType: "application/pdf",
      size: inlinePdf.byteLength,
      data: null,
      driveFileId: "drive-file-123",
    },
    async (fileId, mimeType) => {
      assert.equal(fileId, "drive-file-123");
      assert.equal(mimeType, "application/pdf");
      return new Response(inlinePdf);
    },
  );
  assert.equal(fromDrive.name, "PO-khach-hang.pdf");
  assert.equal(fromDrive.size, inlinePdf.byteLength);

  // Google Doc exports to .docx
  const docxBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
  const fromGoogleDoc = await loadProjectFileBytesForEvidence(
    {
      id: "pf-gdoc-1",
      name: "Bien ban hop",
      mimeType: EVIDENCE_GOOGLE_DOC_MIME_TYPE,
      size: 0,
      data: null,
      driveFileId: "gdoc-123",
    },
    async () => new Response(docxBytes),
  );
  assert.equal(fromGoogleDoc.name, "Bien ban hop.docx");
  assert.equal(fromGoogleDoc.mimeType, EVIDENCE_DOCX_MIME_TYPE);

  // Oversized Drive file (> 4 MiB) is rejected before downloading
  let calledOversized = false;
  await assert.rejects(
    loadProjectFileBytesForEvidence(
      {
        id: "pf-huge",
        name: "video-50mb.pdf",
        mimeType: "application/pdf",
        size: 5 * 1024 * 1024,
        data: null,
        driveFileId: "drive-huge",
      },
      async () => {
        calledOversized = true;
        return new Response(inlinePdf);
      },
    ),
    /tối đa 4 MiB/,
  );
  assert.equal(calledOversized, false);
});
