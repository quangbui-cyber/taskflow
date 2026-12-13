"use client";

import { useActionState, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import type { NextStepPreview } from "@/lib/costflow/nextStepProjection";
import { useRouter } from "next/navigation";
import { costFlowAction, type CostFlowActionState } from "@/app/actions/costflow";
import { useCostFlowToast } from "@/components/costflow/ui/ToastProvider";
import { Button } from "@/components/ui/Button";
import { Alert } from "@/components/ui/Presentation";
import { clearSensitiveValues, isSensitiveField, submissionOutcome, invokeFormAction } from "@/lib/ui/formValues";
import { useDirtyGuard } from "@/lib/ui/useDirtyGuard";

export default function CostFlowActionForm({
  finance,
  command,
  requestId,
  request,
  children,
  label = "Lưu",
  danger = false,
  onSuccess,
  onSensitiveReset,
  showSubmit = true,
  onSubmit,
  className,
  requiredSaveScopes,
  confirmationPreview: providedPreview,
  serverAction = costFlowAction,
}: {
  finance: { project: { id: string }; version: number; operationPreviews?: Record<string, NextStepPreview> };
  command: string;
  requestId?: string;
  request?: {
    module: string;
    currentAttemptId: string | null;
    currentStep: number;
    approvalEvents?: { action: string; attemptId: string | null; submittedVersion: number | null }[];
  };
  children?: ReactNode;
  label?: string;
  danger?: boolean;
  onSuccess?: (result: CostFlowActionState) => void;
  onSensitiveReset?: () => void;
  showSubmit?: boolean;
  onSubmit?: (event: FormEvent<HTMLFormElement>) => void;
  className?: string;
  requiredSaveScopes?: string[];
  confirmationPreview?: NextStepPreview;
  serverAction?: (previous: CostFlowActionState, form: FormData) => Promise<CostFlowActionState>;
}) {
  const confirmationPreview = providedPreview ?? finance.operationPreviews?.[command];
  const router = useRouter();
  const toast = useCostFlowToast();
  const formRef = useRef<HTMLFormElement>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const confirmed = useRef(false);
  const submitterRef = useRef<HTMLElement | null>(null);
  const guard = useDirtyGuard(formRef);
  const expectedReset = useRef<ReturnType<typeof submissionOutcome> | null>(null);
  const [state, action, pending] = useActionState(async (previous: CostFlowActionState, form: FormData) => {
    const result: CostFlowActionState = await invokeFormAction(() => serverAction(previous, form));
    const outcome = submissionOutcome(result, requiredSaveScopes);
    expectedReset.current = outcome;
    const hadSecrets = [...form].some(([name, value]) => isSensitiveField(name) && typeof value === "string" && !!value);
    if (formRef.current) clearSensitiveValues(formRef.current);
    onSensitiveReset?.();
    if (outcome.clearDirty) guard.markClean();
    if (result.success) {
      toast?.success(result.success);
      router.refresh();
      if (outcome.clearDirty) onSuccess?.(result);
    } else if (result.error) {
      toast?.error("Không thể thực hiện thao tác", result.error);
    }
    return { ...result, sensitiveCleared: hadSecrets && outcome.preserveValues };
  }, { sensitiveCleared: false });
  return (
    <form
      ref={formRef}
      action={action}
      onSubmit={event => {
        if (pending) { event.preventDefault(); return; }
        onSubmit?.(event);
        if (event.defaultPrevented) return;
        if (confirmationPreview && !confirmed.current) {
          event.preventDefault();
          submitterRef.current = (event.nativeEvent as SubmitEvent).submitter;
          setConfirmOpen(true);
          return;
        }
        confirmed.current = false;
      }}
      onChangeCapture={event => {
        const field = event.target;
        if (!onSensitiveReset || !(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement || field instanceof HTMLSelectElement) || isSensitiveField(field.name)) return;
        const form = formRef.current;
        if (form && [...new FormData(form)].some(([name, value]) => name === "signatureData" && typeof value === "string" && !!value)) { clearSensitiveValues(form); onSensitiveReset(); }
      }}
      onReset={event => {
        const outcome = expectedReset.current;
        expectedReset.current = null;
        if (outcome?.preserveValues) event.preventDefault();
        else if (outcome?.clearDirty) queueMicrotask(guard.markClean);
      }}
      className={`space-y-4 ${className ?? ""}`.trim()}
    >
      <input type="hidden" name="projectId" value={finance.project.id} />
      <input type="hidden" name="version" value={finance.version} />
      <input type="hidden" name="command" value={command} />
      {requestId && <input type="hidden" name="requestId" value={requestId} />}
      {request && (
        <>
          <input type="hidden" name="module" value={request.module} />
          <input type="hidden" name="attemptId" value={request.currentAttemptId ?? ""} />
          <input type="hidden" name="stepIndex" value={request.currentStep} />
          <input
            type="hidden"
            name="submittedVersion"
            value={
              request.approvalEvents?.find(
                event => event.action === "SUBMIT" && event.attemptId === request.currentAttemptId,
              )?.submittedVersion ?? ""
            }
          />
        </>
      )}
      {children}
      {state.lineErrors?.length ? (
        <ul role="alert">
          {state.lineErrors.map(e => (
            <li key={e.lineId}>
              <a
                className="tf-link"
                href={`#ic-line-${e.lineId}`}
                onClick={() => document.getElementById(`ic-line-${e.lineId}`)?.focus()}
              >
                {e.message}
              </a>
            </li>
          ))}
        </ul>
      ) : null}
      {state.error && <Alert tone="danger" title={state.error} />}
      {state.success && <Alert tone="success" title={state.success} />}
      {"sensitiveCleared" in state && state.sensitiveCleared && (
        <Alert tone="info" title="Đã xóa PIN và chữ ký vừa nhập">Nội dung hồ sơ được giữ lại. Hãy ký xác nhận nội bộ lại trước khi gửi.</Alert>
      )}
      {showSubmit && (
        <div className="flex justify-end border-t border-zinc-100 pt-4">
          <Button type="submit" variant={danger ? "danger" : "primary"} loading={pending} loadingLabel="Đang lưu…">
            {label}
          </Button>
        </div>
      )}
      {confirmationPreview && (
        <ConfirmDialog
          open={confirmOpen}
          onClose={() => setConfirmOpen(false)}
          title={confirmationPreview.label}
          confirmLabel={confirmationPreview.label}
          consequences={confirmationPreview.lines}
          danger={danger}
          pending={pending}
          onConfirm={() => {
            confirmed.current = true;
            setConfirmOpen(false);
            formRef.current?.requestSubmit(submitterRef.current);
            // Native constraint validation can prevent submit before onSubmit runs.
            confirmed.current = false;
          }}
        />
      )}
    </form>
  );
}
