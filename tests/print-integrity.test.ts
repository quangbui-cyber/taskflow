import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { attestApprovedProjection, buildApprovedProjection, computeApprovedProjectionSha256, verifyApprovedProjectionAttestation } from "../lib/workflow/approvedSnapshot";
import { readFinalizedSettlementExportArtifact } from "../lib/costflow/settlementSecurity";

const fixture = () => buildApprovedProjection({
  request: { id: "historical-test", version: 0, module: "COSTFLOW", kind: "ADVANCE", creatorId: "creator", creatorName: "Người lập", title: "Phiếu thử", approvedAt: "2026-11-02T00:00:00.000Z" },
  template: { familyId: "", version: 0, name: "ADVANCE" },
  document: { purpose: "Kiểm thử", content: "", counterparty: "", beneficiary: "", bankAccount: "", bankName: "", dueDate: "" },
  finance: { source: "COSTFLOW", snapshotId: "historical-test:0", amount: "1000000", lines: [{ id: "line", description: "Dịch vụ", amount: "1000000" }] },
  files: [{ id: "file", kind: "PROOF", name: "test.pdf", sha256: "a".repeat(64) }],
  decisions: [{ step: 0, role: "MANAGER", actorId: "manager", action: "APPROVE", decidedAt: "2026-11-02T00:00:00.000Z" }],
  signatures: [{ role: "CREATOR", actorId: "creator", actorName: "Người lập", signedAt: "2026-11-02T00:00:00.000Z", imageSha256: "b".repeat(64), eventHash: "c".repeat(64) }],
});

test("repeat download returns retained artifact bytes and rejects corrupted retained bytes", async () => {
  const bytes = Buffer.from("issued-XLSX-container-with-original-metadata");
  const audit = { artifactStatus: "FINALIZED", artifactBytes: bytes, artifactByteLength: bytes.length, fileSha256: createHash("sha256").update(bytes).digest("hex"), canonicalHash: "source-hash", sourceProjection: { projectionHash: "source-hash" } };
  const client = { settlementExportAudit: { findUnique: async () => audit } } as unknown as Parameters<typeof readFinalizedSettlementExportArtifact>[0];
  assert.deepEqual(Buffer.from((await readFinalizedSettlementExportArtifact(client, "test-audit")).bytes), bytes);
  audit.artifactBytes = Buffer.from("corrupted");
  await assert.rejects(readFinalizedSettlementExportArtifact(client, "test-audit"), /tamper|hash/);
});
const jsonbRoundTrip = (value: unknown): unknown => Array.isArray(value) ? value.map(jsonbRoundTrip) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.length - b.length || a.localeCompare(b)).map(([key, child]) => [key, jsonbRoundTrip(child)])) : value;

test("schema1 digest retains historical issuance order across JSONB key reordering", () => {
  const projection = fixture();
  const original = JSON.stringify(projection);
  const expected = createHash("sha256").update(original).digest("hex");
  const persisted = jsonbRoundTrip(projection) as typeof projection;
  assert.notEqual(JSON.stringify(persisted), original);
  assert.equal(computeApprovedProjectionSha256(persisted), expected);
  assert.equal(JSON.stringify(projection), original);
});

test("old and new attestations verify without accepting changed or unknown payload fields", () => {
  const previous = process.env.DOCUMENT_ATTESTATION_KEY_V1;
  process.env.DOCUMENT_ATTESTATION_KEY_V1 = "synthetic-unit-only-key";
  try {
    const projection = fixture();
    const signature = attestApprovedProjection(projection);
    const persisted = jsonbRoundTrip(projection) as typeof projection;
    assert.equal(verifyApprovedProjectionAttestation(persisted, signature), true);
    const changed = structuredClone(persisted); changed.finance.amount = "999999";
    assert.equal(verifyApprovedProjectionAttestation(changed, signature), false);
    const changedFile = structuredClone(persisted); changedFile.files[0].sha256 = "d".repeat(64);
    assert.equal(verifyApprovedProjectionAttestation(changedFile, signature), false);
    assert.throws(() => computeApprovedProjectionSha256({ ...persisted, extraAuthority: true } as typeof persisted), /schema|trường|field/i);
  } finally {
    if (previous === undefined) delete process.env.DOCUMENT_ATTESTATION_KEY_V1; else process.env.DOCUMENT_ATTESTATION_KEY_V1 = previous;
  }
});

test("new display-template version is hash-bound without changing legacy serialization", () => {
  const legacy = fixture();
  const modern = buildApprovedProjection(legacy, { printTemplateVersion: 2 });
  assert.equal(legacy.printTemplateVersion, undefined);
  assert.equal(modern.printTemplateVersion, 2);
  assert.notEqual(computeApprovedProjectionSha256(modern), computeApprovedProjectionSha256(legacy));
  assert.equal(computeApprovedProjectionSha256(jsonbRoundTrip(modern) as typeof modern), computeApprovedProjectionSha256(modern));
});
