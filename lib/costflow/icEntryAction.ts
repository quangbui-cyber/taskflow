import { workingIcRevision } from "./budgetRevisions";
import { effectiveBaseline } from "./icEffectiveness";
import type { FinanceData } from "./types";

export type IcEntryAction = { primary: { label: string; href: string } | null; notice: string };
/** Read projection only. Mutations still enforce the owning service policy. */
export function deriveIcEntryAction(input: {
  projectId: string; data: FinanceData; actorId: string; actorRole: string; fullAccess: boolean;
  requests: { id: string; state: string; creatorId: string }[];
  people: { id: string; name: string }[];
}): IcEntryAction {
  const { data, projectId, actorId, requests } = input;
  const base = `/projects/${projectId}/costflow`;
  const dossier = (id: string) => `${base}?tab=approvals#request-${id}`;
  const worksheet = (revision: FinanceData["revisions"][number]) => {
    const draft = data.quotationDrafts?.find(value => value.createdBy === actorId && (value.id === revision.pairedDraftId || value.icRevisionId === revision.id));
    if (draft) {
      const source = draft.sourceQuotationId ?? draft.latestQuotationId ?? revision.quotationId;
      if (draft.workspaceMode === "ic" && source) return `${base}/quotations/${source}/ic?draftId=${encodeURIComponent(draft.id)}`;
      return `${base}/paired?draftId=${encodeURIComponent(draft.id)}`;
    }
    return `${base}/paired?revisionId=${encodeURIComponent(revision.id)}`;
  };
  if (!input.fullAccess) return { primary: null, notice: "" };
  let working, effective;
  try { working = workingIcRevision(data, requests); effective = effectiveBaseline(data.revisions); }
  catch { return { primary: null, notice: "Cần đối soát các phiên bản IC trước khi tạo hoặc sửa." }; }
  const canCreate = !data.closed && ["ACCOUNT", "ADMIN"].includes(input.actorRole);
  const current = working ?? effective;
  if (current) {
    const request = requests.find(value => value.id === current.requestId);
    if (!request) return { primary: null, notice: "Chưa đối chiếu được hồ sơ của IC. Tải lại hoặc liên hệ Admin." };
    if (working && request.state === "DRAFT") {
      if (current.effective) return { primary: null, notice: "IC có hiệu lực nhưng hồ sơ đang ghi nháp. Cần đối soát trạng thái." };
      const own = request.creatorId === actorId && current.createdBy === actorId;
      return own && canCreate
        ? { primary: { label: "Tiếp tục nháp", href: worksheet(current) }, notice: effective ? `IC-R${effective.number} vẫn là ngân sách có hiệu lực.` : "" }
        : { primary: { label: "Xem hồ sơ IC", href: dossier(request.id) }, notice: `Bản nháp do ${input.people.find(person => person.id === request.creatorId)?.name ?? "người lập"} giữ. Chỉ người lập được sửa, gửi hoặc hủy nháp; liên hệ người lập để xử lý.` };
    }
    if (working && request.state === "SUBMITTED") return { primary: { label: "Xem hồ sơ đang duyệt", href: dossier(request.id) }, notice: current.effective ? "IC đã có hiệu lực sau Quản lý duyệt; hồ sơ tiếp tục trình duyệt." : "IC đang trình duyệt. Xử lý tại hồ sơ hiện tại." };
    if (canCreate && (!working || request.state === "RETURNED" && request.creatorId === actorId)) return { primary: { label: "Lập điều chỉnh", href: worksheet(current) }, notice: effective ? `Ngân sách IC-R${effective.number} vẫn giữ hiệu lực cho đến khi có thay đổi hợp lệ.` : "Tạo phiên bản liên kết từ hồ sơ được trả; bản cũ được giữ trong lịch sử." };
    return { primary: { label: "Xem hồ sơ IC", href: dossier(request.id) }, notice: data.closed ? "Tài chính dự án đã đóng; chỉ xem hồ sơ." : "" };
  }
  if (!canCreate) return { primary: null, notice: data.closed ? "Tài chính dự án đã đóng." : "Cần Account lập IC đầu tiên." };
  const quote = data.quotations?.at(-1);
  return { primary: { label: "Lập Báo giá & IC", href: `${base}/paired${quote ? `?quotationId=${encodeURIComponent(quote.id)}` : ""}` }, notice: "" };
}
