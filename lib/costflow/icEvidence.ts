import type { IcLine, IcEvidenceSupplement, RequestPayload } from "./types";

export class IcEvidenceError extends Error {
  constructor(public lineErrors: { lineId: string; message: string }[]) {
    super("Mỗi dòng IC cần minh chứng hoặc lý do chưa có minh chứng.");
  }
}

export function validateIcEvidence(lines: IcLine[]) {
  const errors = lines
    .filter(line => !line.evidenceIds?.length && !line.evidenceReason?.trim())
    .map(line => ({ lineId: line.id, message: `${line.description || "Dòng chưa đặt tên"}: thêm minh chứng hoặc nhập lý do.` }));
  if (errors.length) throw new IcEvidenceError(errors);
}

export function validateIcSubmissionEvidence(lines: IcLine[]) {
  const errors = lines
    .filter(line => !line.evidenceIds?.length)
    .map(line => ({ lineId: line.id, message: `${line.description || "Dòng chưa đặt tên"}: phải có ít nhất một file minh chứng trước khi trình IC.` }));
  if (errors.length) {
    const error = new IcEvidenceError(errors);
    error.message = "Mỗi dòng IC phải có file minh chứng trước khi trình duyệt; lý do chỉ được dùng khi lưu nháp.";
    throw error;
  }
}

export function requestEvidenceIds(requests: { id: string; payload: unknown }[], supplements: IcEvidenceSupplement[]) {
  const requestIds = new Set(requests.map(r => r.id));
  const ids = new Set<string>();
  for (const r of requests) {
    if (!r.payload || typeof r.payload !== "object") continue;
    const p = r.payload as RequestPayload & Record<string, unknown>;
    for (const id of p.evidenceIds ?? []) {
      if (typeof id === "string" && id) ids.add(id);
    }
    for (const line of p.lines ?? []) {
      for (const id of line.evidenceIds ?? []) {
        if (typeof id === "string" && id) ids.add(id);
      }
    }
    if (typeof p.beneficiaryProofId === "string" && p.beneficiaryProofId) ids.add(p.beneficiaryProofId);
    if (typeof p.proofId === "string" && p.proofId) ids.add(p.proofId);
    if (Array.isArray(p.actualCostManifest)) {
      for (const entry of p.actualCostManifest) {
        if (!entry || typeof entry !== "object") continue;
        const record = entry as Record<string, unknown>;
        for (const key of ["icEvidenceIds", "evidenceIds"] as const) {
          const list = record[key];
          if (Array.isArray(list)) {
            for (const id of list) {
              if (typeof id === "string" && id) ids.add(id);
            }
          }
        }
      }
    }
  }
  for (const s of supplements) {
    if (!requestIds.has(s.requestId)) continue;
    for (const id of s.evidenceIds) {
      if (typeof id === "string" && id) ids.add(id);
    }
  }
  return [...ids];
}

function hasPrefix(bytes: Uint8Array, expected: readonly number[], offset = 0): boolean {
  if (bytes.byteLength < offset + expected.length) return false;
  for (let i = 0; i < expected.length; i += 1) {
    if (bytes[offset + i] !== expected[i]) return false;
  }
  return true;
}

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d] as const; // %PDF-
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const JPEG_MAGIC = [0xff, 0xd8, 0xff] as const;
const RIFF_MAGIC = [0x52, 0x49, 0x46, 0x46] as const; // RIFF
const WEBP_MAGIC = [0x57, 0x45, 0x42, 0x50] as const; // WEBP at offset 8

export function previewMime(mime: string, bytes: Uint8Array) {
  if (mime === "application/pdf" && hasPrefix(bytes, PDF_MAGIC)) return mime;
  if (mime === "image/png" && hasPrefix(bytes, PNG_MAGIC)) return mime;
  if (mime === "image/jpeg" && hasPrefix(bytes, JPEG_MAGIC)) return mime;
  if (mime === "image/webp" && hasPrefix(bytes, RIFF_MAGIC, 0) && hasPrefix(bytes, WEBP_MAGIC, 8)) return mime;
  return null;
}
