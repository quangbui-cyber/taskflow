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
