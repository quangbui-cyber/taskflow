export type ApprovedPaymentReference = { stableLineId: string; versionId: string; approvalEventId: string; approvalAttemptId: string };
export type SelectedAdvanceReference = { advanceRequestId: string; advanceLineId: string; selectedAmount: string };
type PaymentLine = { sourceSnapshot: unknown; amount?: string; icRevisionId?: string; recipientKey?: string };

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function assertFreshSupplierVersions(current: { frozenSupplierVersionId: string; frozenBankVersionId: string }, expected: { supplierVersionId: unknown; bankVersionId: unknown }) {
  if (!expected.supplierVersionId || !expected.bankVersionId || current.frozenSupplierVersionId !== expected.supplierVersionId || current.frozenBankVersionId !== expected.bankVersionId) throw new Error("NCC hoặc tài khoản đã đổi phiên bản. Tải lại, kiểm tra thông tin và ký lại trước khi gửi.");
}

/** Read-only parser; malformed historical references never fall back to latest. */
export function paymentLineActualReferences(sourceSnapshot: unknown) {
  const source = object(sourceSnapshot);
  const raw = Array.isArray(source.approvedActualRefs) ? source.approvedActualRefs : source.actualCostVersionId ? [{ versionId: source.actualCostVersionId, approvalEventId: source.approvalId, approvalAttemptId: source.approvalAttemptId }] : [];
  return raw.flatMap(value => {
    const ref = object(value);
    return typeof ref.versionId === "string" && typeof ref.approvalEventId === "string" && typeof ref.approvalAttemptId === "string"
      ? [{ stableLineId: typeof ref.stableLineId === "string" ? ref.stableLineId : "", versionId: ref.versionId, approvalId: ref.approvalEventId, approvalAttemptId: ref.approvalAttemptId }] : [];
  });
}

/** Preserve exact immutable references. A newer AC version is never a replacement. */
export function paymentResubmissionSources(lines: PaymentLine[]) {
  const actuals: ApprovedPaymentReference[] = [];
  for (const line of lines) {
    const source = object(line.sourceSnapshot);
    const refs = Array.isArray(source.approvedActualRefs) ? source.approvedActualRefs : [];
    for (const raw of refs) {
      const ref = object(raw);
      if (![ref.stableLineId, ref.versionId, ref.approvalEventId, ref.approvalAttemptId].every(value => typeof value === "string" && value.length > 0)) throw new Error("Nguồn AC của hồ sơ cũ không đầy đủ. Cần đối soát trước khi trình lại.");
      actuals.push(ref as ApprovedPaymentReference);
    }
  }
  if (new Set(actuals.map(ref => ref.stableLineId)).size !== actuals.length) throw new Error("Nguồn AC của hồ sơ cũ bị trùng.");
  return actuals;
}

export function assertSameActualReferences(expected: ApprovedPaymentReference[], actual: ApprovedPaymentReference[]) {
  const sorted = (refs: ApprovedPaymentReference[]) => refs.map(r => [r.stableLineId, r.versionId, r.approvalEventId, r.approvalAttemptId].join("\0")).sort();
  if (!expected.length || JSON.stringify(sorted(expected)) !== JSON.stringify(sorted(actual))) throw new Error("Nguồn AC đã thay đổi. Không tự đổi phiên bản AC khi trình lại; đối soát hồ sơ nguồn trước.");
}

export function assertReturnedPaymentSource(source: { projectId: string | null; creatorId: string; kind: string; state: string; version: number }, input: { projectId: string; actorId: string; kind: string; version: number }) {
  if (source.projectId !== input.projectId || source.creatorId !== input.actorId || source.kind !== input.kind || !["RETURNED", "REJECTED"].includes(source.state) || source.version !== input.version) throw new Error("Hồ sơ nguồn hoặc phiên bản đã thay đổi; chỉ người lập được trình lại đúng hồ sơ bị trả/từ chối.");
}

export function assertRetainedAdvanceSelection(expected: SelectedAdvanceReference[], actual: { advanceLineId: string; selectedAmount: string }[]) {
  const key = (refs: { advanceLineId: string; selectedAmount: string }[]) => refs.map(r => `${r.advanceLineId}\0${r.selectedAmount}`).sort();
  if (JSON.stringify(key(expected)) !== JSON.stringify(key(actual))) throw new Error("Giữ nguyên nguồn và số tiền tạm ứng đã phân bổ khi trình lại. Cần đối soát riêng trước khi thay đổi phân bổ.");
}
