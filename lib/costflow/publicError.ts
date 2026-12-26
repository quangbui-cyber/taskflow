export type PublicCostFlowFailureCode = "CONFIGURATION" | "STALE_SOURCE" | "REPEATED_ACTION" | "SOURCE_INTEGRITY" | "VALIDATION" | "UNAVAILABLE";

/** Public copy only. No error object, identifier, key or diagnostic payload is returned. */
export function publicCostFlowFailure(error: unknown): { code: PublicCostFlowFailureCode; message: string } {
  const message = error instanceof Error ? error.message : "";
  if (/thiếu\s+[A-Z][A-Z0-9_]*_[A-Z0-9_]+|(?:environment variable|process\.env|DATABASE_URL|DOCUMENT_ATTESTATION_KEY)/i.test(message)) {
    return { code: "CONFIGURATION", message: "Chức năng này chưa được cấu hình đầy đủ. Liên hệ Admin để kiểm tra trước khi thử lại." };
  }
  if (/producer tuple.*(?:stale|snapshot)|(?:phiên bản|dữ liệu).*(?:stale|đã thay đổi)/i.test(message)) {
    return { code: "STALE_SOURCE", message: "Dữ liệu nguồn đã thay đổi. Tải lại để đối chiếu phiên bản mới trước khi gửi lại." };
  }
  if (/idempotency/i.test(message)) {
    return { code: "REPEATED_ACTION", message: "Lần gửi này trùng với một thao tác đã ghi nhận. Kiểm tra hồ sơ và các khoản đã chọn trước khi thử lại." };
  }
  if (/binding hash|mã băm.*(?:không.*khớp|thiếu)|HMAC|attestation/i.test(message)) {
    return { code: "SOURCE_INTEGRITY", message: "Chưa xác minh được bản dữ liệu dùng cho hồ sơ. Liên hệ Admin để kiểm tra nguồn và phiên bản trước khi tiếp tục." };
  }
  if (!message || error instanceof TypeError || error instanceof SyntaxError || /Prisma|\b(?:SELECT|INSERT|UPDATE|DELETE)\b.*\b(?:FROM|INTO|SET)\b|\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b|\n\s+at\s|(?:TypeError|SyntaxError|ECONNREFUSED|fetch failed)|[A-Z]:\\|node_modules/i.test(message)) {
    return { code: "UNAVAILABLE", message: "Chưa hoàn tất thao tác. Kiểm tra trạng thái hồ sơ trước khi thử lại; liên hệ Admin nếu lỗi tiếp diễn." };
  }
  return { code: "VALIDATION", message };
}
