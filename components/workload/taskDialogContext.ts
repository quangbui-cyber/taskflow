"use client";

import { createContext, useContext } from "react";

/** W-64: số bước sống của việc đang mở, TaskStepsPanel báo lên dialog việc. */
export type TaskDialogSteps = { projectId: string; done: number; total: number };

export type TaskDialogContextValue = {
  /** Trạng thái đang chọn trong dialog (chưa chắc đã lưu). */
  status: string;
  canMarkDone: boolean;
  /** Đóng việc: đặt trạng thái Xong và lưu dialog. */
  markDone: () => void;
  /** Hỏi lại nếu dialog còn thay đổi chưa lưu; false là ở lại. */
  confirmLeave: () => boolean;
  reportSteps: (steps: TaskDialogSteps | null) => void;
};

export const TaskDialogContext = createContext<TaskDialogContextValue | null>(null);

export const useTaskDialog = () => useContext(TaskDialogContext);
