import { decide, type ApprovalRecord, type Decision } from "@/lib/workflow/approval";
import { icDecisionPolicy } from "./icEffectiveness";

export type NextStepPreview = { label: string; version: number; state: string; nextAssigneeId: string | null; lines: string[] };
type Request = ApprovalRecord & { kind: string; version: number };
const signedKinds = ["ADVANCE", "VENDOR_PAYMENT", "REIMBURSEMENT"];

export function paymentSubmissionPreview(version: number, manager: { id: string; name: string } | undefined): NextStepPreview {
  return { version, label: "Gửi duyệt hồ sơ chi", state: "SUBMITTED", nextAssigneeId: manager?.id ?? null, lines: [
    manager ? `Người nhận bước tiếp theo: ${manager.name} (Quản lý trực tiếp).` : "Chưa có Quản lý trực tiếp đang hoạt động; cần bổ sung phân công trước khi gửi.",
    "Người lập được rút hồ sơ chưa hoàn tất duyệt; không sửa trực tiếp phiên bản đang trình.",
    "Máy chủ kiểm tra nguồn, chứng từ, chữ ký và phiên bản khi gửi. Gửi duyệt chưa cấp quyền chi và chưa ghi nhận tiền thực tế.",
  ] };
}

export function cashConfirmationPreview(request: Request & { cashAssigneeId: string; signingEvidenceState?: string | null; refund?: string }, actorId: string): NextStepPreview | undefined {
  if (request.state !== "APPROVED" || request.cashAssigneeId !== actorId || !signedKinds.includes(request.kind) || !["DIGITAL_CONFIRMED", "PHYSICAL_CONFIRMED"].includes(request.signingEvidenceState ?? "")) return undefined;
  const refund = request.kind === "REIMBURSEMENT" && /^\d+$/.test(request.refund ?? "") && BigInt(request.refund!) > BigInt(0);
  return { version: request.version, label: refund ? "Xác nhận đã thu tiền hoàn trả" : "Xác nhận đã chi tiền", state: request.state, nextAssigneeId: null,
    lines: [refund ? "Ghi nhận khoản tiền hoàn trả đã thu, theo người nhận và các dòng được chọn trong biểu mẫu." : "Ghi nhận khoản tiền đã chi, theo người nhận và các dòng được chọn trong biểu mẫu.", "Chứng từ và số tiền được máy chủ đối chiếu trước khi lưu; thao tác lặp không được tạo thêm giao dịch.", "Hồ sơ duyệt và hiệu lực IC được giữ nguyên. Giao dịch tiền không tự duyệt AC hoặc đóng tài chính.", "Giao dịch đã lưu giữ trong lịch sử; sai sót cần đối soát riêng, không sửa đè giao dịch gốc."] };
}

/** Generic commands have no selected recipient until the form is filled. The
 * manager identity and financial state come from the authorized server read. */
export function operationConfirmationPreviews(version: number, manager?: { id: string; name: string }) {
  const entries: Array<[string, string, string[]]> = [
    ["SUBMIT", "Gửi duyệt hồ sơ", ["Hồ sơ chuyển tới người được phân công ở bước đầu và không sửa trực tiếp khi đang trình.", "IC bắt đầu có hiệu lực khi Quản lý duyệt; gửi hồ sơ chưa ghi nhận tiền."]],
    ["DISCARD_IC_DRAFT", "Hủy bản nháp IC", ["Chỉ hủy bản nháp chưa từng gửi và chưa có hiệu lực; người lập có thể dùng worksheet để lập IC mới.", "Bản nháp chuyển sang Đã rút, lịch sử được giữ; không thay đổi ngân sách hoặc tiền."]],
    ["SUBMIT_SETTLEMENT_DOSSIER", "Gửi duyệt quyết toán", ["Quyết toán được gửi theo chuỗi Quản lý, Kế toán và CEO đã phân công.", "Không sửa trực tiếp bản đang trình. Gửi duyệt chưa ghi nhận tiền hoặc đóng tài chính."]],
    ["RESUBMIT_SETTLEMENT_DOSSIER", "Trình lại quyết toán", ["Bản sửa được trình lại từ bước đầu, giữ lịch sử bản đã xét.", "Chỉ nguồn đủ điều kiện được đưa vào bản sửa; không tự ghi nhận tiền hoặc đóng tài chính."]],
    ["CANCEL_SETTLEMENT_DOSSIER", "Hủy hồ sơ quyết toán", ["Máy chủ kiểm tra quyền và trạng thái trước khi hủy; hồ sơ đã khóa hoặc có giao dịch phải đối soát theo luồng riêng.", "Lịch sử, chứng từ và tiền đã ghi được giữ nguyên."]],
    ["REQUEST_CLOSE_PROJECT", "Gửi yêu cầu đóng tài chính", [`${manager ? manager.name : "Quản lý phụ trách project"} nhận yêu cầu; gửi yêu cầu chưa đóng tài chính.`, "Quản lý chỉ chấp thuận khi điều kiện nội bộ và phía khách hàng đều đạt trên đúng phiên bản."]],
    ["REQUEST_REOPEN_PROJECT", "Gửi yêu cầu mở lại tài chính", [`${manager ? manager.name : "Quản lý phụ trách project"} xét phạm vi được sửa; gửi yêu cầu chưa mở tài chính.`, "Chỉ sửa theo phạm vi đã được chấp thuận; giữ nguyên hồ sơ, chữ ký và giao dịch cũ."]],
    ["DECIDE_FINANCIAL_CLOSE", "Xác nhận quyết định đóng/mở tài chính", ["Chấp thuận đóng chỉ có hiệu lực khi kiểm tra lại đủ điều kiện trên đúng phiên bản; trả lại hoặc từ chối giữ trạng thái tài chính hiện tại.", "Chấp thuận mở lại cho phép xử lý theo phạm vi đã duyệt. Tiền và hồ sơ gốc được giữ trong lịch sử."]],
    ["CREATE_REOPENED_SETTLEMENT_VERSION", "Lập bản sửa quyết toán", ["Tạo phiên bản mới trong phạm vi Quản lý đã duyệt; bản cũ được giữ nguyên.", "Khoản đã chi phải được thu hồi theo quy trình trước khi chi lại; lập bản sửa chưa tạo giao dịch tiền."]],
    ["SETTLEMENT_CASH", "Ghi nhận tiền quyết toán", ["Chỉ xác nhận tiền đã thu hoặc chi thực tế, đúng người nhận, chiều tiền và khoản nghĩa vụ được chọn.", "Máy chủ kiểm tra số dư, chứng từ và thao tác lặp. Không tự đổi kết quả duyệt hoặc đóng tài chính."]],
    ["ADD_CUSTOMER_CASH_IN", "Ghi nhận tiền khách hàng đã trả", ["Ghi nhận khoản đã thu kèm chứng từ và cập nhật phần khách hàng còn phải trả.", "Không tạo khoản chi nội bộ, không cấp quyền thanh toán và không tự đóng tài chính."]],
    ["SAVE_CUSTOMER_LIQUIDATION", "Lưu phiên bản thanh lý", ["Lưu biên bản đã ký theo phiên bản mới để làm nguồn doanh thu; bản trước được giữ lại.", "Không ghi nhận tiền khách hàng đã trả, tiền chi nội bộ hoặc tự đóng tài chính."]],
  ];
  return Object.fromEntries(entries.map(([command, label, lines]) => [command, { version, label, state: "SERVER_RECHECK", nextAssigneeId: command.startsWith("REQUEST_") ? manager?.id ?? null : null, lines: [...lines, "Máy chủ kiểm tra lại quyền và phiên bản khi xác nhận."] }])) as Record<string, NextStepPreview>;
}

export function settlementDecisionPreviews(request: Request, actorId: string, people: { id: string; name: string }[]): Partial<Record<Decision, NextStepPreview>> {
  if (request.state !== "SUBMITTED" || request.steps[request.currentStep]?.assigneeId !== actorId) return {};
  return Object.fromEntries((["APPROVE", "RETURN"] as const).map(action => {
    const approved = action === "APPROVE" && request.currentStep + 1 === request.steps.length;
    const nextAssigneeId = action === "RETURN" ? request.creatorId : approved ? null : request.steps[request.currentStep + 1]?.assigneeId ?? null;
    const name = people.find(person => person.id === nextAssigneeId)?.name ?? "người được phân công";
    return [action, { version: request.version, label: action === "RETURN" ? "Trả quyết toán để sửa" : "Duyệt quyết toán", state: action === "RETURN" ? "RETURNED" : approved ? "APPROVED" : "SUBMITTED", nextAssigneeId, lines: [nextAssigneeId ? `Bước tiếp theo: ${name} ${action === "RETURN" ? "xử lý bản sửa và trình lại từ đầu" : "tiếp tục xét duyệt"}.` : "Đã hoàn tất chuỗi duyệt quyết toán.", approved ? "Nguồn đủ điều kiện được khóa vào phiên bản quyết toán đã duyệt; các giao dịch tiền vẫn được xử lý riêng." : "Giữ lịch sử bản đã trình; không sửa trực tiếp bản đang được xét.", "Quyết định không tạo giao dịch tiền, không đổi hiệu lực IC và không tự đóng tài chính."] }];
  })) as Partial<Record<Decision, NextStepPreview>>;
}

/** Read-only explanation of the existing approval engine; never a mutation permit.
 * Called from loadFinance after its visibility/actor filtering.
 */
export function nextStepProjection(request: Request, actorId: string, action: Decision, people: { id: string; name: string }[]): NextStepPreview | null {
  if (!Number.isSafeInteger(request.version) || request.version < 1) return null;
  let next;
  try {
    next = decide(request, actorId, action, "preview", icDecisionPolicy(request.kind, request.steps[request.currentStep]?.role, action));
  } catch { return null; }
  const current = request.steps[request.currentStep];
  const nextAssigneeId = next.state === "SUBMITTED" ? request.steps[next.currentStep]?.assigneeId ?? null
    : action === "RETURN" || action === "REJECT" ? request.creatorId : null;
  const nextName = people.find(person => person.id === nextAssigneeId)?.name;
  const label = action === "APPROVE" ? request.kind === "IC" && current?.role === "CEO" ? "Phê duyệt IC"
    : signedKinds.includes(request.kind) ? "Ký xác nhận nội bộ và duyệt" : "Duyệt hồ sơ"
    : action === "RETURN" ? "Trả hồ sơ để sửa" : action === "REJECT" ? "Từ chối hồ sơ" : "Rút hồ sơ";
  const lines = [nextAssigneeId ? `Bước tiếp theo: ${nextName ?? "người được phân công"}${action === "RETURN" || action === "REJECT" ? " nhận kết quả." : " xử lý hồ sơ."}` : "Không còn bước duyệt tiếp theo trong lần trình này."];
  if (action === "WITHDRAW") lines.push(request.kind === "IC" ? "IC này ngừng hiệu lực ngân sách; lịch sử và giao dịch tiền đã ghi được giữ lại." : "Hồ sơ chuyển sang Đã rút; lịch sử và giao dịch đã ghi được giữ lại.");
  else if (request.kind === "IC") {
    if (action === "APPROVE" && current?.role === "MANAGER") lines.push("IC bắt đầu có hiệu lực ngân sách sau quyết định của Quản lý; hồ sơ tiếp tục trình duyệt.");
    else lines.push("Quyết định này không tự vô hiệu ngân sách IC đã có hiệu lực từ Quản lý duyệt.");
  }
  if (action === "REJECT") lines.push("Hồ sơ bị từ chối không cấp quyền thanh toán thông thường.");
  if (next.state === "SUBMITTED") lines.push("Người lập có thể rút khi hồ sơ chưa hoàn tất duyệt; không sửa trực tiếp bản đang trình.");
  else if (next.state === "RETURNED") lines.push("Người lập xử lý bản sửa và trình lại theo luồng của hồ sơ; bản đã xét được giữ trong lịch sử.");
  else lines.push("Không sửa trực tiếp bản đã xét; việc lập bản tiếp theo tuân theo trạng thái hồ sơ.");
  lines.push("Quyết định duyệt không ghi nhận giao dịch tiền thực tế. Quyền và phiên bản được máy chủ kiểm tra lại khi xác nhận.");
  return { label, version: request.version, state: next.state, nextAssigneeId, lines };
}

export function dossierDecisionPreviews(request: Request, actorId: string, people: { id: string; name: string }[]) {
  return Object.fromEntries((["APPROVE", "RETURN", "REJECT", "WITHDRAW"] as const).flatMap(action => {
    const preview = nextStepProjection(request, actorId, action, people);
    return preview ? [[action, preview]] : [];
  })) as Partial<Record<Decision, NextStepPreview>>;
}

/** Separate DD sheet engine; ordinary three-step approval does not apply. */
export function actualCostDecisionPreviews(sheet: { canDecide: boolean; state: string; mutationVersion: number }): Partial<Record<"APPROVED" | "RETURNED", NextStepPreview>> {
  if (!sheet.canDecide || sheet.state !== "SUBMITTED") return {};
  return Object.fromEntries((["APPROVED", "RETURNED"] as const).map(state => [state, {
    label: state === "APPROVED" ? "Duyệt toàn bộ Bảng AC" : "Trả lại toàn bộ Bảng AC",
    version: sheet.mutationVersion, state, nextAssigneeId: null,
    lines: state === "APPROVED"
      ? ["DD xác nhận toàn bộ phiên bản Bảng AC đang trình, gồm các lưu ý đã xác nhận.", "Khoản đã duyệt được dùng làm căn cứ hồ sơ chi theo quyền hiện có; không ghi nhận giao dịch tiền.", "Thay đổi tiếp theo phải theo phiên bản và khóa sử dụng; không sửa đè bản đã duyệt."]
      : ["Toàn bộ Bảng AC được trả cho Account xử lý bản sửa; lý do trả lại là bắt buộc.", "Bản đang trình và lịch sử được giữ lại; bản sửa phải gửi DD duyệt lại.", "Thao tác này không ghi nhận giao dịch tiền hoặc tự đóng tài chính."],
  }]));
}
