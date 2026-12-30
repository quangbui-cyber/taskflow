"use client";

import { useMemo, useState } from "react";
import DeadlineField from "@/components/DeadlineField";
import {
  CalendarCard,
  DateField,
  DateRangeField,
  DateTimeField,
  RangeCalendarCard,
  ScheduleField,
  dateKeyFromDate,
  parseDateKey,
  vnTodayKey,
} from "@/components/TemporalFields";

export default function DayTimePickerShowcase() {
  const today = vnTodayKey();
  const plusDays = (n: number) => {
    const d = parseDateKey(today) ?? new Date();
    d.setDate(d.getDate() + n);
    return dateKeyFromDate(d);
  };

  const [deadlineEnd, setDeadlineEnd] = useState(`${today}T17:00`);
  const [deadlineStart, setDeadlineStart] = useState(`${today}T09:00`);
  const [deadlineCompact, setDeadlineCompact] = useState("");
  const [crmDate, setCrmDate] = useState(today);

  const [rangeStart, setRangeStart] = useState(today);
  const [rangeEnd, setRangeEnd] = useState(() => plusDays(6));

  const [singleDate, setSingleDate] = useState(today);
  const [compactDate, setCompactDate] = useState("");

  const [dateTime, setDateTime] = useState(`${today}T14:30`);

  const [scheduleDate, setScheduleDate] = useState(today);
  const [scheduleStart, setScheduleStart] = useState("10:00");
  const [scheduleEnd, setScheduleEnd] = useState("11:30");

  const [cardDate, setCardDate] = useState(today);
  const [cardRangeStart, setCardRangeStart] = useState(today);
  const [cardRangeEnd, setCardRangeEnd] = useState(() => plusDays(9));

  const highlightedDates = useMemo(
    () => [plusDays(-3), plusDays(2), plusDays(5), plusDays(10)],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [today]
  );

  return (
    <main className="mx-auto max-w-6xl px-5 py-8 sm:px-8">
      <header className="mb-8 flex flex-wrap items-end justify-between gap-4 border-b border-zinc-200/80 pb-5">
        <div>
          <span className="inline-flex items-center rounded-full bg-brand-100 px-2.5 py-0.5 text-[11px] font-semibold text-brand-800">
            Untitled UI Adapted · myCreative
          </span>
          <h1 className="mt-2 text-2xl font-bold tracking-[-0.02em] text-zinc-900">
            Bộ Component Date &amp; Time Picker
          </h1>
          <p className="mt-1 text-sm text-zinc-500">
            Adapt theo thiết kế Untitled UI React (lịch tròn rounded-full, ô nhập ngày + Hôm nay, Range dual-month có Presets sidebar, Calendar Card &amp; Range Calendar Card).
          </p>
        </div>
      </header>

      {/* Row 1: Popover Pickers */}
      <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">
        <section className="rounded-2xl border border-zinc-200/80 bg-white p-5 shadow-[0_1px_3px_rgb(16_24_40_/_0.04)]">
          <h2 className="text-sm font-semibold text-zinc-900">1. Date Picker (DateField)</h2>
          <p className="mt-0.5 mb-4 text-xs text-zinc-500">
            Chọn nhanh 1 ngày, có ô nhập dd/mm/yyyy + Hôm nay.
          </p>
          <div className="space-y-3">
            <DateField label="Ngày tiêu chuẩn" value={singleDate} onChange={setSingleDate} />
            <div className="grid grid-cols-2 gap-2">
              <DateField
                label="Compact"
                compact
                value={compactDate}
                onChange={setCompactDate}
                placeholder="Bắt đầu"
              />
              <DateField
                label="Invalid"
                compact
                invalid
                value={compactDate}
                onChange={setCompactDate}
                placeholder="Kết thúc"
              />
            </div>
          </div>
          <p className="mt-4 rounded-lg bg-zinc-50 px-3 py-1.5 font-mono text-[11px] text-zinc-600">
            {singleDate || "—"}
          </p>
        </section>

        <section className="rounded-2xl border border-zinc-200/80 bg-white p-5 shadow-[0_1px_3px_rgb(16_24_40_/_0.04)]">
          <h2 className="text-sm font-semibold text-zinc-900">2. Date Time Picker</h2>
          <p className="mt-0.5 mb-4 text-xs text-zinc-500">
            Ngày + 1 mốc giờ 24h (CostFlow giao dịch).
          </p>
          <DateTimeField
            label="Thời điểm giao dịch"
            value={dateTime}
            onChange={setDateTime}
          />
          <p className="mt-4 rounded-lg bg-zinc-50 px-3 py-1.5 font-mono text-[11px] text-zinc-600">
            {dateTime || "—"}
          </p>
        </section>

        <section className="rounded-2xl border border-zinc-200/80 bg-white p-5 shadow-[0_1px_3px_rgb(16_24_40_/_0.04)]">
          <h2 className="text-sm font-semibold text-zinc-900">3. Date Range Picker + Presets</h2>
          <p className="mt-0.5 mb-4 text-xs text-zinc-500">
            Dual-month + sidebar 8 presets + ô nhập start/end.
          </p>
          <DateRangeField
            label="Thời gian thực hiện"
            startValue={rangeStart}
            endValue={rangeEnd}
            onChange={(s, e) => {
              setRangeStart(s);
              setRangeEnd(e);
            }}
          />
          <p className="mt-4 rounded-lg bg-zinc-50 px-3 py-1.5 font-mono text-[11px] text-zinc-600">
            {rangeStart || "—"} → {rangeEnd || "—"}
          </p>
        </section>

        <section className="rounded-2xl border border-zinc-200/80 bg-white p-5 shadow-[0_1px_3px_rgb(16_24_40_/_0.04)]">
          <h2 className="text-sm font-semibold text-zinc-900">4. DeadlineField (Task)</h2>
          <p className="mt-0.5 mb-4 text-xs text-zinc-500">
            Ngày + hạn chót + tùy chọn thêm giờ bắt đầu.
          </p>
          <div className="space-y-3">
            <DeadlineField
              label="Thời gian thực hiện"
              startValue={deadlineStart}
              value={deadlineEnd}
              onStartChange={setDeadlineStart}
              onChange={setDeadlineEnd}
            />
            <DeadlineField
              label="Compact"
              value={deadlineCompact}
              onChange={setDeadlineCompact}
              compact
            />
          </div>
          <p className="mt-4 rounded-lg bg-zinc-50 px-3 py-1.5 font-mono text-[11px] text-zinc-600">
            {deadlineStart || "—"} · {deadlineEnd || "—"}
          </p>
        </section>

        <section className="rounded-2xl border border-zinc-200/80 bg-white p-5 shadow-[0_1px_3px_rgb(16_24_40_/_0.04)]">
          <h2 className="text-sm font-semibold text-zinc-900">5. DeadlineField (dateOnly CRM)</h2>
          <p className="mt-0.5 mb-4 text-xs text-zinc-500">
            Chọn 1 ngày có xác nhận Áp dụng (CRM dialogs).
          </p>
          <DeadlineField dateOnly label="Ngày dự kiến" value={crmDate} onChange={setCrmDate} />
          <p className="mt-4 rounded-lg bg-zinc-50 px-3 py-1.5 font-mono text-[11px] text-zinc-600">
            {crmDate || "—"}
          </p>
        </section>

        <section className="rounded-2xl border border-zinc-200/80 bg-white p-5 shadow-[0_1px_3px_rgb(16_24_40_/_0.04)]">
          <h2 className="text-sm font-semibold text-zinc-900">6. ScheduleField (Lịch họp)</h2>
          <p className="mt-0.5 mb-4 text-xs text-zinc-500">
            Ngày + khung giờ bắt đầu/kết thúc + badge thời lượng.
          </p>
          <ScheduleField
            label="Thời gian họp"
            date={scheduleDate}
            startTime={scheduleStart}
            endTime={scheduleEnd}
            onChange={(d, s, e) => {
              setScheduleDate(d);
              setScheduleStart(s);
              setScheduleEnd(e);
            }}
          />
          <p className="mt-4 rounded-lg bg-zinc-50 px-3 py-1.5 font-mono text-[11px] text-zinc-600">
            {scheduleDate} · {scheduleStart} – {scheduleEnd}
          </p>
        </section>
      </div>

      {/* Row 2: Standalone Untitled UI Cards */}
      <div className="mt-8 space-y-6">
        <div>
          <h2 className="text-base font-semibold text-zinc-900">7. Calendar Card &amp; Range Calendar Card</h2>
          <p className="mt-0.5 text-xs text-zinc-500">
            Dùng trực tiếp dạng inline card (hỗ trợ highlightedDates dot indicator, 2 tháng song song và presets).
          </p>
        </div>

        <div className="flex flex-wrap items-start gap-6">
          <CalendarCard
            value={cardDate}
            onChange={setCardDate}
            highlightedDates={highlightedDates}
            onCancel={() => setCardDate(today)}
            onApply={(v) => setCardDate(v)}
          />

          <div className="min-w-0 flex-1">
            <RangeCalendarCard
              startValue={cardRangeStart}
              endValue={cardRangeEnd}
              onChange={(s, e) => {
                setCardRangeStart(s);
                setCardRangeEnd(e);
              }}
              onClear={() => {
                setCardRangeStart("");
                setCardRangeEnd("");
              }}
              onCancel={() => {
                setCardRangeStart(today);
                setCardRangeEnd(plusDays(9));
              }}
              onApply={(s, e) => {
                setCardRangeStart(s);
                setCardRangeEnd(e);
              }}
            />
          </div>
        </div>
      </div>
    </main>
  );
}
