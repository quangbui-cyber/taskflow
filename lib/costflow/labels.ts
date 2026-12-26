import { COSTFLOW_ROLE_LABELS } from "./terminology";

export const KIND_LABELS: Record<string, string> = {
  IC: "Dự toán IC",
  ACTUAL_COST_APPROVAL: "Duyệt toàn bộ Bảng AC",
  AC_REVISION: "Sửa chi phí AC",
  ADVANCE: "Đề nghị tạm ứng",
  VENDOR_PAYMENT: "Đề nghị thanh toán NCC",
  REIMBURSEMENT: "Hoàn tạm ứng",
  CLOSE: "Đóng tài chính",
  REOPEN: "Mở lại tài chính",
  CANCEL: "Hủy hồ sơ",
};

export const KIND_INFO: Record<string, { label: string; tone: "info" | "warning" | "success" | "neutral" }> = {
  IC: { label: "Dự toán IC", tone: "info" },
  ACTUAL_COST_APPROVAL: { label: "Duyệt toàn bộ Bảng AC", tone: "info" },
  ADVANCE: { label: "Đề nghị tạm ứng (ĐNTU)", tone: "info" },
  VENDOR_PAYMENT: { label: "Đề nghị thanh toán (ĐNTT)", tone: "warning" },
  REIMBURSEMENT: { label: "Hoàn tạm ứng (ĐNHTU)", tone: "success" },
  AC_REVISION: { label: "Sửa chi phí AC", tone: "warning" },
  CLOSE: { label: "Đóng tài chính", tone: "neutral" },
  REOPEN: { label: "Mở lại tài chính", tone: "neutral" },
  CANCEL: { label: "Hủy hồ sơ", tone: "neutral" }
};

export const STATE_LABELS: Record<string, string> = {
  DRAFT: "Nháp",
  SUBMITTED: "Chờ duyệt",
  APPROVED: "Đã duyệt",
  RETURNED: "Đã trả",
  REJECTED: "Từ chối",
  WITHDRAWN: "Đã rút",
  CANCELLED: "Đã hủy",
};

export const STATE_TONES: Record<string, "neutral" | "info" | "success" | "warning" | "danger"> = {
  DRAFT: "neutral",
  SUBMITTED: "info",
  APPROVED: "success",
  RETURNED: "warning",
  REJECTED: "danger",
  WITHDRAWN: "neutral",
  CANCELLED: "neutral",
};

export const STATE_INFO: Record<string, { label: string; tone: "neutral" | "info" | "success" | "warning" | "danger" }> = {
  DRAFT: { label: "Bản nháp", tone: "neutral" },
  SUBMITTED: { label: "Đang chờ duyệt", tone: "info" },
  APPROVED: { label: "Đã phê duyệt", tone: "success" },
  RETURNED: { label: "Đã trả để sửa", tone: "warning" },
  REJECTED: { label: "Từ chối", tone: "danger" },
  WITHDRAWN: { label: "Đã rút", tone: "neutral" },
  CANCELLED: { label: "Đã hủy", tone: "neutral" }
};

export const ACTION_LABELS: Record<string, string> = {
  APPROVE: "Duyệt",
  RETURN: "Trả hồ sơ",
  REJECT: "Từ chối",
  WITHDRAW: "Rút hồ sơ",
  SUBMIT: "Gửi duyệt",
  DECIDE: "Ghi quyết định",
  TRANSFER: "Chuyển giao",
  CASH: "Xác nhận tiền thực tế",
  CONFIGURE: "Phân công",
  ADD_PO: "Thêm PO",
  ADD_BRIEF: "Thêm Brief",
  SAVE_QUOTATION: "Lưu phiên bản báo giá",
  SAVE_IC: "Lưu IC nháp",
  BENEFICIARY: "Cập nhật người thụ hưởng",
  EXPENSE: "Ghi chi phí AC",
  EXPENSE_EVIDENCE: "Bổ sung chứng từ",
  REVISE_EXPENSE: "Trình bản sửa chi phí",
  CREATE_REQUEST: "Lập hồ sơ",
};

export const ROLE_LABELS = COSTFLOW_ROLE_LABELS;

export const CORRECTION_CAPABILITY_LABELS: Record<string, string> = {
  ADD_NEW_AC: "Thêm AC mới", CORRECT_RECIPIENT: "Sửa người nhận", CORRECT_AMOUNT: "Sửa số tiền",
  REPLACE_EVIDENCE: "Thay chứng từ ở phiên bản mới", RECOVER_CASH: "Thu hồi tiền đã chi",
};
export const CORRECTION_STATE_LABELS: Record<string, string> = {
  ...STATE_LABELS, REQUESTED: "Chờ Quản lý xét", PENDING: "Chờ xử lý", NOT_CREATED: "Chưa lập",
  VERSION_CREATED: "Đã lập phiên bản sửa", RECOVERY_PENDING: "Chờ thu hồi tiền",
  APPROVAL_PENDING: "Chờ duyệt bản sửa", PAYMENT_PENDING: "Chờ chi lại", SIGNING_PENDING: "Chờ ký xác nhận",
  COMPLETED: "Đã hoàn tất", OPEN: "Đang xử lý", CHO_KY: "Chờ ký xác nhận",
  DIGITAL_CONFIRMED: "Đã ký xác nhận nội bộ", PHYSICAL_CONFIRMED: "Đã xác nhận bản ký giấy", UNSIGNED: "Chưa ký",
  RECOVERY_IN: "Chờ thu hồi tiền", BLOCKED_RECOVERY: "Chờ thu hồi trước khi chi lại", COMPLETE: "Đã hoàn tất", AVAILABLE: "Có thể xử lý", BLOCKED: "Chưa đủ điều kiện", PAID: "Đã chi đủ", READY: "Sẵn sàng xử lý",
};
export const AC_EVIDENCE_LABELS: Record<string, string> = {
  VENDOR_CONTRACT_PO: "Hợp đồng / PO nhà cung cấp", ACCEPTANCE_HANDOVER: "Biên bản nghiệm thu / bàn giao",
  VAT_INVOICE: "Hóa đơn VAT", PAYMENT_PROOF: "Chứng từ thanh toán", FIELD_PHOTO_REPORT: "Ảnh hiện trường / báo cáo",
};
export const AC_AUDIT_LABELS: Record<string, string> = {
  UNBUDGETED: "Ngoài IC", OVER_IC: "Vượt IC", MISSING_EVIDENCE: "Thiếu chứng từ", UNAPPROVED: "Chưa duyệt",
  LOCKED: "Đã khóa sử dụng", UNMATCHED_PAYMENT: "Chưa khớp tiền", OVERDUE_MILESTONE: "Quá hạn thanh toán",
};

export function recipientDisplayName(
  key: string,
  usersMap: Map<string, string>,
  beneficiaries: { id: string; name: string }[],
  suppliers: { id: string; version: { legalName: string } }[] = []
): string {
  if (key.startsWith("USER:")) {
    return usersMap.get(key.slice(5)) ?? "Nhân viên";
  }
  if (key.startsWith("SUPPLIER:")) return suppliers.find(supplier => supplier.id === key.split(":")[1])?.version.legalName ?? "NCC";
  return beneficiaries.find(b => b.id === key.slice(7))?.name ?? "NCC";
}
