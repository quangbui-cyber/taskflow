"use client";

import type { ReactNode } from "react";
import { Button } from "./Button";
import { Dialog } from "./Dialog";

export function ConfirmDialog({ open, onClose, onConfirm, title, confirmLabel, consequences, danger = false, pending = false, error, children }: {
  open: boolean; onClose: () => void; onConfirm: () => void; title: string; confirmLabel: string;
  consequences: readonly string[]; danger?: boolean; pending?: boolean; error?: string; children?: ReactNode;
}) {
  return <Dialog open={open} onClose={onClose} title={title} closeDisabled={pending}
    footer={<><Button variant="secondary" onClick={onClose} disabled={pending}>Quay lại</Button>
      <Button variant={danger ? "danger" : "primary"} onClick={onConfirm} loading={pending} loadingLabel="Đang xử lý…">{confirmLabel}</Button></>}>
    <ul className="list-disc space-y-2 pl-5">{consequences.map((line, index) => <li key={index}>{line}</li>)}</ul>
    {children}
    {error && <p role="alert" className="mt-4 text-[var(--danger)]">{error}</p>}
  </Dialog>;
}
