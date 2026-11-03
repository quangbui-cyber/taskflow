export const COSTFLOW_TERMS = {
  IC: { label: "IC", explanation: "Dự toán giá vốn; có hiệu lực ngân sách từ khi Quản lý duyệt, không phải tiền đã chi." },
  AC: { label: "AC", explanation: "Chi phí thực tế đã phát sinh; số tiền đã thanh toán được theo dõi riêng." },
  NET: { label: "Trước VAT", explanation: "Giá trị chưa bao gồm thuế VAT." },
  GROSS: { label: "Gồm VAT", explanation: "Giá trị đã bao gồm thuế VAT của khoản đó." },
  PROFIT: { label: "Lợi nhuận trước VAT", explanation: "Doanh thu trước VAT trừ AC phát sinh trước VAT; chưa đủ dữ liệu thì chưa xác định lợi nhuận." },
  MARGIN: { label: "Tỷ suất lợi nhuận", explanation: "Tỷ lệ lợi nhuận trên doanh thu trước VAT; không tính tỷ lệ khi doanh thu bằng không." },
  IC_ESTIMATE: { label: "Biên dự toán", explanation: "Báo giá trước VAT trừ IC trước VAT; khác lợi nhuận tính theo AC đã phát sinh." },
  CASH_OUT: { label: "Tiền đã chi", explanation: "Giao dịch chi tiền đã ghi nhận; duyệt hồ sơ không tự tạo giao dịch tiền." },
  CASH_IN: { label: "Tiền đã thu", explanation: "Giao dịch thu tiền đã ghi nhận; không phải một quyết định phê duyệt." },
  RECEIVABLE: { label: "Khách còn phải trả", explanation: "Giá trị phải thu gồm VAT từ nguồn đủ điều kiện trừ tiền khách đã trả." },
  SIGNING: { label: "Ký xác nhận nội bộ", explanation: "Chữ ký và PIN xác nhận đúng phiên bản hồ sơ trong hệ thống nội bộ." },
  SNAPSHOT: { label: "Bản lưu tại thời điểm xác nhận", explanation: "Nội dung được lưu theo đúng phiên bản để tra cứu và đối chiếu về sau." },
  REVISION: { label: "Phiên bản điều chỉnh", explanation: "Bản sửa có nguồn và lịch sử riêng; không sửa đè bản đã được xác nhận." },
  CORRECTION: { label: "Phạm vi sửa sau quyết toán", explanation: "Chỉ được sửa trong phạm vi đã được Quản lý chấp thuận; tiền thực tế được xử lý riêng." },
  EMPLOYEE_ADVANCE: { label: "Tạm ứng nhân sự", explanation: "Khoản chi sử dụng nguồn tạm ứng cho nhân sự." },
  EMPLOYEE_OUT_OF_POCKET: { label: "Nhân sự tự chi", explanation: "Khoản chi do nhân sự dùng tiền cá nhân; nghĩa vụ hoàn trả cần được đối soát." },
  VENDOR_ADVANCE: { label: "Tạm ứng NCC", explanation: "Khoản tạm ứng cho nhà cung cấp." },
  VENDOR_PAYMENT: { label: "Thanh toán NCC", explanation: "Khoản thanh toán cho nhà cung cấp theo hồ sơ và thẩm quyền tương ứng." },
  VENDOR_DIRECT: { label: "Chi trực tiếp cho NCC", explanation: "Khoản chi trực tiếp cho nhà cung cấp hoặc đối tác." },
  QUOTATION_GROSS: { label: "Báo giá · Gồm VAT", explanation: "Giá trị gồm VAT theo phiên bản báo giá được sử dụng làm nguồn." },
  SIGNED_LIQUIDATION_NET: { label: "Thanh lý đã ký · Trước VAT", explanation: "Doanh thu trước VAT theo bản thanh lý đã ký." },
} as const;

export type CostFlowTerm = keyof typeof COSTFLOW_TERMS;
export const COSTFLOW_ROLE_LABELS: Record<string, string> = {
  CREATOR: "Người lập", ACCOUNT: "Account", MANAGER: "Quản lý", ACCOUNTANT: "Kế toán",
  CEO: "CEO", AC_DD: "Người duyệt AC (DD)", ADMIN: "Admin", USER: "Nhân sự",
  OPERATIONS: "Người thực hiện", CASH_ASSIGNEE: "Người phụ trách tiền",
};

export function costFlowTerm(key: CostFlowTerm) { return COSTFLOW_TERMS[key]; }
export function costFlowRoleLabel(code: string) { return COSTFLOW_ROLE_LABELS[code] ?? "Vai trò chưa xác định"; }
export function costFlowCodeLabel(code: string) {
  return Object.hasOwn(COSTFLOW_TERMS, code)
    ? COSTFLOW_TERMS[code as CostFlowTerm].label
    : "Chưa xác định";
}

// Technical identities remain valid in transport, stored values and lookup keys.
export const FORBIDDEN_VISIBLE_CODES = [
  "VENDOR_DIRECT", "QUOTATION_GROSS", "SIGNED_LIQUIDATION_NET", "EMPLOYEE_ADVANCE",
  "EMPLOYEE_OUT_OF_POCKET", "VENDOR_ADVANCE", "ACTUAL_COST_APPROVAL", "AC_REVISION",
  "DIGITAL_CONFIRMED", "PHYSICAL_CONFIRMED", "MANAGER", "ACCOUNTANT", "AC_DD",
] as const;
