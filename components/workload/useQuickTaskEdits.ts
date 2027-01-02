"use client";

import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import { updateTask } from "@/app/actions/tasks";
import { useInteraction } from "@/components/InteractionProvider";
import type { TaskDTO } from "@/lib/types";

export type QuickPatch = { assigneeId?: string | null; status?: string; dueDate?: string | null; startDate?: string | null };

/** Đổi nhanh trên dòng: hiện ngay giá trị mới tới khi máy chủ trả bản việc mới hơn, lỗi thì trả về như cũ. */
export function useQuickTaskEdits() {
  const router = useRouter();
  const { notify } = useInteraction();
  const [edits, setEdits] = useState<Record<string, { updatedAt: string; patch: QuickPatch }>>({});

  const isSaving = useCallback((task: TaskDTO) => edits[task.id]?.updatedAt === task.updatedAt, [edits]);
  const apply = useCallback((task: TaskDTO): TaskDTO => isSaving(task) ? { ...task, ...edits[task.id].patch } : task, [edits, isSaving]);

  async function save(task: TaskDTO, patch: QuickPatch) {
    setEdits((prev) => ({ ...prev, [task.id]: { updatedAt: task.updatedAt, patch } }));
    let error: string | undefined;
    try {
      error = (await updateTask(task.id, { ...patch, expectedUpdatedAt: task.updatedAt })).error;
    } catch {
      error = "Chưa lưu được, thử lại";
    }
    if (error) {
      setEdits((prev) => Object.fromEntries(Object.entries(prev).filter(([id]) => id !== task.id)));
      notify({ message: error, tone: "error" });
    }
    router.refresh();
  }

  return { apply, isSaving, save };
}
