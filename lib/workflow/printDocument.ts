import "server-only";

import type { WorkflowApprovedSnapshot } from "@prisma/client";
import { createVerificationQrDataUrl } from "@/components/workflow/QrCode";
import type { WorkflowPrintDocument } from "@/components/WorkflowPrintView";
import { computeApprovedProjectionSha256, verifyApprovedProjectionAttestation, type WorkflowApprovedProjection } from "./approvedSnapshot";
import { absolutePublicVerificationUrl, deriveAuthorizedPublicTokenForSnapshot } from "./publicVerification";

export class ApprovedPrintUnavailableError extends Error {
  constructor(public readonly reason: "HASH" | "ATTESTATION" | "MISSING") {
    super(reason === "MISSING" ? "Hồ sơ này chưa có bản duyệt bất biến để in." : reason === "HASH" ? "Nội dung bản duyệt không khớp mã băm đã lưu." : "Chưa xác thực được nguồn phát hành của bản duyệt bằng khóa hiện tại.");
    this.name = "ApprovedPrintUnavailableError";
  }
}

export async function approvedSnapshotPrintDocument(snapshot: WorkflowApprovedSnapshot): Promise<WorkflowPrintDocument> {
  const projection = snapshot.projection as unknown as WorkflowApprovedProjection;
  const digest = computeApprovedProjectionSha256(projection);
  if (digest !== snapshot.projectionSha256) throw new ApprovedPrintUnavailableError("HASH");
  if (snapshot.attestationKeyId !== "v1" || !verifyApprovedProjectionAttestation(projection, { keyId: "v1", algorithm: "HMAC-SHA256", value: snapshot.attestation })) {
    throw new ApprovedPrintUnavailableError("ATTESTATION");
  }
  const evidenceConfirmed =
    (snapshot.mode === "DIGITAL" && snapshot.evidenceState === "DIGITAL_CONFIRMED") ||
    (snapshot.mode === "PHYSICAL" && snapshot.evidenceState === "PHYSICAL_CONFIRMED");
  const qrDataUrl = evidenceConfirmed
    ? await createVerificationQrDataUrl(absolutePublicVerificationUrl(await deriveAuthorizedPublicTokenForSnapshot(snapshot.id)))
    : undefined;
  return {
    code: `HS-${projection.request.id.slice(-8).toUpperCase()}`,
    title: projection.request.title,
    kind: projection.request.kind,
    approvedAt: projection.request.approvedAt,
    creatorName: projection.request.creatorName,
    amount: projection.finance.amount,
    content: projection.document.content || projection.document.purpose,
    financeLines: projection.finance.lines,
    signatures: projection.signatures.map(item => ({ role: item.role, name: item.actorName, signedAt: item.signedAt })),
    projectionSha256: snapshot.projectionSha256,
    signingMode: snapshot.mode as "DIGITAL" | "PHYSICAL",
    qrDataUrl,
    isDraft: false,
    printTemplateVersion: projection.printTemplateVersion ?? 1,
  };
}
