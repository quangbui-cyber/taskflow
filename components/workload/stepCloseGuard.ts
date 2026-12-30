export function openStepsWarning({ fromStatus, toStatus, done, total }: {
  fromStatus: string; toStatus: string; done: number; total: number;
}) {
  const open = total - done;
  return toStatus === "DONE" && fromStatus !== "DONE" && open > 0
    ? "Còn " + open + " bước chưa xong. Vẫn đóng việc này?"
    : null;
}
