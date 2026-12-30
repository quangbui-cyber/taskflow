/**
 * Header Content-Disposition cho file tải về / xem trực tiếp.
 *
 * Giá trị header HTTP chỉ được chứa ký tự Latin-1; tên file tiếng Việt (nhất là
 * tên từ macOS, lưu dấu ở dạng tổ hợp) làm `new Response` ném lỗi và trả về 500.
 * Vì vậy `filename=` chỉ dùng ASCII, còn tên đầy đủ nằm ở `filename*=` (RFC 5987).
 */
function buildContentDisposition(dispositionType: "attachment" | "inline", fileName: string) {
  const name = fileName.normalize("NFC");
  const fallback = dispositionType === "inline" ? "preview" : "download";
  const asciiName =
    name
      // Bỏ dấu tiếng Việt để tên dự phòng vẫn đọc được: "BÁO GIÁ" → "BAO GIA"
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/đ/g, "d")
      .replace(/Đ/g, "D")
      .replace(/[^\x20-\x7e]|["\\]/g, "_")
      .trim() || fallback;
  const encodedName = encodeURIComponent(name).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `${dispositionType}; filename="${asciiName}"; filename*=UTF-8''${encodedName}`;
}

export function attachmentDisposition(fileName: string) {
  return buildContentDisposition("attachment", fileName);
}

export function inlineDisposition(fileName: string) {
  return buildContentDisposition("inline", fileName);
}
