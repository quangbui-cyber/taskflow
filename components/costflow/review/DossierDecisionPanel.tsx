"use client";
import { useState } from "react";
import { UserCheck, PenTool, ShieldCheck } from "lucide-react";
import { SignaturePad } from "@/components/SignaturePad";
import ActionForm from "@/components/CostFlowActionForm";
import type { Finance, Request } from "@/components/CostFlowPanel";
import { Button } from "@/components/ui/Button";
import { Select, Textarea } from "@/components/ui/Field";
import { Alert, Badge } from "@/components/ui/Presentation";
import { isProjectSettlementRequest } from "@/lib/costflow/projectSettlement";
import { ROLE_LABELS as ROLE_LABEL } from "@/lib/costflow/labels";

/** One decision form/transport in dialog and full-page review. */
export function DossierDecisionPanel({ finance, request, user, usersMap }: { finance: Finance; request: Request; user: { id: string; role: string }; usersMap: Map<string,string> }) {
  const [decision, setDecision] = useState("APPROVE");
  const [corrections, setCorrections] = useState([""]);
  const [approverSignedData, setApproverSignedData] = useState<string | null>(null);
  const [approverSignedPin, setApproverSignedPin] = useState("");
  const [approverSignPadOpen, setApproverSignPadOpen] = useState(false);
  const current = request.steps[request.currentStep];
  const isProjectSettlement = isProjectSettlementRequest(request.kind, request.payload);
  const isSignedKind = !isProjectSettlement && ["ADVANCE", "VENDOR_PAYMENT", "REIMBURSEMENT"].includes(request.kind);
  const revision = request.kind === "IC" ? finance.data.revisions.find(item => item.requestId === request.id) : undefined;
  const ceoOptional = request.kind === "IC" && current?.role === "CEO";
  const samePerson = request.steps.filter(step => step.assigneeId === user.id).length > 1 || request.creatorId === user.id;
  const preview = request.decisionPreviews?.[decision as "APPROVE" | "RETURN" | "REJECT"];
  return <>
      {/* 1. ĐẾN LƯỢT DUYỆT (DECIDE) */}
      {request.kind !== "ACTUAL_COST_APPROVAL" && request.state === "SUBMITTED" && current?.assigneeId === user.id && (
        <div id={`request-decision-${request.id}`} className="p-4 rounded-xl border-2 border-[var(--info)] bg-[var(--info-soft)] space-y-4 scroll-mt-4">
          <div className="flex items-center gap-2 text-sm font-bold text-[var(--info)]">
            <UserCheck size={18} aria-hidden="true" />
            <span>Đến lượt bạn đưa ra quyết định với vai trò: {ROLE_LABEL[current.role] ?? "Người xử lý"}</span>
          </div>

          {samePerson && (
            <Alert tone="warning" title="Bạn xử lý nhiều vai trò">
              Hệ thống ghi nhận từng quyết định độc lập theo từng cấp duyệt. Mỗi bước cần một quyết định riêng.
            </Alert>
          )}

          {!preview && <Alert tone="warning" title="Tải lại hồ sơ để kiểm tra bước xử lý hiện tại" />}
          <ActionForm
            finance={finance}
            command={isProjectSettlement ? "DECIDE_SETTLEMENT_DOSSIER" : "DECIDE"}
            onSensitiveReset={() => { setApproverSignedData(null); setApproverSignedPin(""); }}
            requestId={request.id}
            request={request}
            showSubmit={!!preview && !(isSignedKind && decision === "APPROVE" && !approverSignedData)}
            label={preview?.label ?? "Ghi nhận quyết định"}
            confirmationPreview={preview}
            danger={decision === "REJECT"}
            className="tf-dossier-decision-form"
          >
            {isProjectSettlement && <input type="hidden" name="settlementVersion" value={request.version} />}
            <Select
              name="decision"
              label="Quyết định phê duyệt"
              value={decision}
              onChange={event => setDecision(event.target.value)}
            >
              <option value="APPROVE">
                {current.role === "ACCOUNTANT"
                  ? "Kiểm tra đạt, xác minh người nhận và chuyển CEO"
                  : revision
                  ? current.role === "MANAGER" ? `Duyệt IC-R${revision.number}` : "Phê duyệt IC"
                  : "Chấp thuận / Phê duyệt"}
              </option>
              <option value="RETURN">
                {ceoOptional ? "Trả để sửa (Giữ hiệu lực IC)" : "Trả hồ sơ để sửa"}
              </option>
              {!isProjectSettlement && <option value="REJECT">
                {ceoOptional ? "Từ chối IC (Giữ hiệu lực IC)" : "Từ chối"}
              </option>}
            </Select>

            <Textarea
              name="reason"
              required={!ceoOptional && decision !== "APPROVE"}
              label={ceoOptional ? "Ghi chú của CEO (không bắt buộc)" : "Ý kiến / Lý do"}
              hint={
                ceoOptional
                  ? "Có thể để trống; người xử lý, thời điểm và kết quả vẫn được lưu."
                  : "Bắt buộc khi trả hoặc từ chối"
              }
            />

            {/* Approver Digital Signing Block with 6-digit PIN */}
            {isSignedKind && decision === "APPROVE" && (
              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <PenTool size={15} className="text-brand-600" aria-hidden="true" />
                    <span className="text-xs font-bold text-[var(--foreground)] uppercase tracking-wide">
                      Ký xác nhận nội bộ
                    </span>
                  </div>
                  <Badge tone={approverSignedData ? "success" : "warning"}>
                    {approverSignedData ? "Đã nhập chữ ký, chờ gửi duyệt" : "Cần ký xác nhận nội bộ"}
                  </Badge>
                </div>

                {approverSignedData ? (
                  <div className="flex items-center justify-between gap-3 p-3 rounded-lg border border-emerald-200 bg-emerald-50/50">
                    <div className="flex items-center gap-3">
                      <div className="w-16 h-10 bg-white rounded border border-emerald-300 flex items-center justify-center p-1 shadow-xs">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={approverSignedData}
                          alt="Chữ ký phê duyệt"
                          className="max-w-full max-h-full object-contain"
                        />
                      </div>
                      <div className="text-xs">
                        <p className="font-semibold text-emerald-950">
                          {usersMap.get(user.id) ?? "Người xử lý"} ({ROLE_LABEL[current.role] ?? current.role})
                        </p>
                        <p className="text-[11px] text-emerald-700 flex items-center gap-1 font-medium">
                          <ShieldCheck size={12} />
                          PIN sẽ được máy chủ xác thực khi gửi
                        </p>
                      </div>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setApproverSignPadOpen(true)}
                      className="text-xs"
                    >
                      Ký lại
                    </Button>
                  </div>
                ) : (
                  <div className="p-3 rounded-lg border border-amber-200 bg-amber-50/60 space-y-2">
                    <p className="text-xs text-amber-900 leading-relaxed">
                      Chứng từ thanh toán/tạm ứng thuộc phạm vi này cần hình ảnh chữ ký nội bộ và PIN 6 số. Máy chủ xác thực PIN và khóa chữ ký vào đúng phiên bản; đây không phải chữ ký số CA.
                    </p>
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      onClick={() => setApproverSignPadOpen(true)}
                      className="text-xs"
                    >
                      <PenTool size={13} className="mr-1.5" />
                      Nhập chữ ký và PIN
                    </Button>
                  </div>
                )}

                {/* Hidden inputs to pass signature & PIN with form action */}
                <input type="hidden" name="signatureData" value={approverSignedData || ""} />
                <input type="hidden" name="signaturePin" value={approverSignedPin || ""} />
              </div>
            )}

            {/* Dynamic Return Correction Items */}
            {decision === "RETURN" && !ceoOptional && (
              <fieldset className="space-y-3 p-3 rounded-lg border border-[var(--border)] bg-[var(--surface)]">
                <legend className="font-semibold text-xs text-[var(--foreground)] uppercase">
                  Danh sách nội dung cần sửa
                </legend>
                {corrections.map((item, index) => (
                  <div className="flex items-end gap-2" key={index}>
                    <div className="flex-1">
                      <Textarea
                        name="correctionItems"
                        label={`Nội dung ${index + 1}`}
                        value={item}
                        onChange={event =>
                          setCorrections(values =>
                            values.map((value, i) => (i === index ? event.target.value : value))
                          )
                        }
                        required
                      />
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={corrections.length === 1}
                      onClick={() => setCorrections(values => values.filter((_, i) => i !== index))}
                    >
                      Bỏ
                    </Button>
                  </div>
                ))}
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setCorrections(values => [...values, ""])}
                >
                  + Thêm nội dung cần sửa
                </Button>
              </fieldset>
            )}

            {/* Accountant Checklist */}
            {current.role === "ACCOUNTANT" && decision === "APPROVE" && (
              <label className="flex items-start gap-2 text-xs font-medium text-[var(--foreground)] p-2.5 rounded-lg border border-[var(--warning)] bg-[var(--warning-soft)]">
                <input type="checkbox" name="reviewConfirmed" value="yes" required className="mt-0.5" />
                <span>
                  Đã kiểm tra đủ thông tin, chứng từ, phiên bản, người thụ hưởng và liên kết IC trước khi chuyển CEO.
                </span>
              </label>
            )}

            {/* Manager Approval Notice */}
            {current.role === "MANAGER" && revision && (
              <Alert title="Hiệu lực ngay sau quyết định của Quản lý">
                Duyệt sẽ thiết lập ngân sách hiệu lực bằng IC-R{revision.number} và chuyển riêng sang bước Kế toán. Quyết định này không cấp quyền thanh toán tiền mặt.
              </Alert>
            )}

            {/* CEO Return / Reject Policy Alert */}
            {ceoOptional && ["RETURN", "REJECT"].includes(decision) && (
              <Alert
                tone="warning"
                title={decision === "RETURN" ? `Trả IC-R${revision?.number} để sửa?` : `Từ chối IC-R${revision?.number}?`}
              >
                {decision === "RETURN"
                  ? "Bản đã xét được giữ nguyên; hệ thống tạo một phiên bản sửa liên kết và trình lại từ Quản lý. Ngân sách hiện hành không tự bị vô hiệu."
                  : "Kết quả trình duyệt được lưu; ngân sách đã có hiệu lực không tự bị vô hiệu. Quyết định này không cấp quyền thanh toán."}
              </Alert>
            )}

            {/* Disabled submit button when approver signature is pending */}
            {isSignedKind && decision === "APPROVE" && !approverSignedData && (
              <div className="flex flex-col sm:flex-row items-center justify-between gap-2 border-t border-zinc-100 pt-4">
                <span className="text-xs text-amber-700 font-medium">
                  Nhập chữ ký và PIN trước khi duyệt hồ sơ.
                </span>
                <Button
                  type="button"
                  variant="primary"
                  disabled
                  title="Cần ký xác nhận nội bộ trước khi phê duyệt"
                >
                  {current.role === "MANAGER" && revision
                    ? `Duyệt IC-R${revision.number}`
                    : "Duyệt hồ sơ (chưa nhập chữ ký)"}
                </Button>
              </div>
            )}
          </ActionForm>

          {/* Approver SignaturePad Dialog */}
          {approverSignPadOpen && (
            <SignaturePad
              open={approverSignPadOpen}
              onClose={() => setApproverSignPadOpen(false)}
              onConfirm={(dataUrl, pin) => {
                setApproverSignedData(dataUrl);
                setApproverSignedPin(pin ?? "");
                setApproverSignPadOpen(false);
              }}
              userName={usersMap.get(user.id) ?? "Người xử lý"}
              userRoleTitle={ROLE_LABEL[current?.role ?? ""] ?? user.role}
              title={`Ký phê duyệt chứng từ — ${request.title}`}
            />
          )}
        </div>
      )}

  </>;
}
