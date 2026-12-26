import type { ISODate } from "@/lib/workload/stageAContract";
import { countdownLabel, diffDays, formatDayMonth } from "@/lib/workload/timelineDates";

/**
 * W-56: đếm ngược ngày sự kiện, dạng chữ liền dòng, kế thừa cỡ chữ của dòng chứa nó.
 * Ngày đã qua chỉ hiện ngày, không hiện D+n.
 */
export default function EventCountdown({ asOf, date, withDate = false }: { asOf: ISODate; date: ISODate; withDate?: boolean }) {
  const days = diffDays(asOf, date);
  const label = days >= 0 ? countdownLabel(asOf, date) : null;
  const tone = days >= 0 && days <= 7 ? "text-brand-700" : "text-zinc-700";
  return (
    <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap tabular-nums" title={`Ngày sự kiện ${formatDayMonth(date)}${label ? ` · ${label}` : ""}`}>
      {withDate && <span>Sự kiện {formatDayMonth(date)}</span>}
      {withDate && label && <span aria-hidden="true">·</span>}
      {label && <span className={`font-semibold ${tone}`}>{label}</span>}
    </span>
  );
}
