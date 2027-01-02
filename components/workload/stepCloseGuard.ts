import { TASK_CANCELLED } from "@/lib/types";

/** Mọi bước còn sống đã xong, đủ điều kiện hỏi đóng việc cha. */
export function allStepsDone(steps: readonly { status: string }[]) {
  const live = steps.filter(({ status }) => status !== TASK_CANCELLED);
  return live.length > 0 && live.every(({ status }) => status === "DONE");
}

export function openStepsWarning({ fromStatus, toStatus, done, total }: {
  fromStatus: string; toStatus: string; done: number; total: number;
}) {
  const open = total - done;
  return toStatus === "DONE" && fromStatus !== "DONE" && open > 0
    ? "Còn " + open + " bước chưa xong. Vẫn đóng việc này?"
    : null;
}
