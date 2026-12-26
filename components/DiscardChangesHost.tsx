"use client";
import { useEffect, useRef, useState } from "react";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { registerDiscardPrompt } from "@/lib/ui/discardPrompt";

export function DiscardChangesHost() {
  const [open, setOpen] = useState(false);
  const pending = useRef<((accepted: boolean) => void) | null>(null);
  useEffect(() => {
    const unregister = registerDiscardPrompt(() => {
      // A second navigation must not replace the destination awaiting confirmation.
      if (pending.current) return Promise.resolve(false);
      return new Promise<boolean>(resolve => { pending.current = resolve; setOpen(true); });
    });
    return () => { unregister(); pending.current?.(false); pending.current = null; };
  }, []);
  const finish = (accepted: boolean) => {
    const resolve = pending.current;
    pending.current = null;
    setOpen(false);
    resolve?.(accepted);
  };
  return <ConfirmDialog open={open} onClose={() => finish(false)} onConfirm={() => finish(true)}
    title="Bỏ thay đổi chưa lưu?" confirmLabel="Bỏ thay đổi và tiếp tục" danger
    consequences={["Nội dung chưa lưu trong biểu mẫu sẽ không được giữ khi bạn rời màn hình hoặc đóng biểu mẫu.", "Chọn Quay lại để tiếp tục chỉnh sửa và lưu nội dung."]} />;
}
