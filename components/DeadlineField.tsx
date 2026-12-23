"use client";

import { useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CalendarDays, ChevronDown, Clock, Plus } from "lucide-react";
import {
  CalendarGrid,
  HALF_HOUR_SLOTS,
  TimeStepper,
  formatDurationSlots,
  formatVnDate,
  nearestHalfHourSlot,
  parseDateKey,
  trapPopoverFocus,
  useDismissPopover,
  useFloatingPosition,
  vnTodayKey,
} from "@/components/TemporalFields";

const HOURS = Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, "0"));

function pad(value: number) {
  return String(value).padStart(2, "0");
}

function normalizeHalfHour(date: Date) {
  const normalized = new Date(date);
  const minutes = normalized.getMinutes();
  normalized.setSeconds(0, 0);
  if (minutes < 15) normalized.setMinutes(0);
  else if (minutes < 45) normalized.setMinutes(30);
  else {
    normalized.setHours(normalized.getHours() + 1);
    normalized.setMinutes(0);
  }
  return normalized;
}

export function toDeadlineLocalValue(iso: string) {
  const date = normalizeHalfHour(new Date(iso));
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function splitValue(value: string) {
  const [date = "", time = ""] = value.split("T");
  const [hour = "09", minute = "00"] = time.split(":");
  return {
    date,
    time: `${HOURS.includes(hour) ? hour : "09"}:${minute === "30" ? "30" : "00"}`,
  };
}

function composeValue(date: string, time: string) {
  return date && time ? `${date}T${time}` : "";
}

export default function DeadlineField({
  name,
  startName,
  label = "Hạn chót",
  value,
  startValue,
  defaultValue = "",
  defaultStartValue = "",
  onChange,
  onStartChange,
  className = "",
  compact = false,
  dateOnly = false,
  required = false,
  id,
  invalid,
  describedBy,
  maxDate,
}: {
  name?: string;
  startName?: string;
  label?: string;
  value?: string;
  startValue?: string;
  defaultValue?: string;
  defaultStartValue?: string;
  onChange?: (value: string) => void;
  onStartChange?: (value: string) => void;
  className?: string;
  compact?: boolean;
  dateOnly?: boolean;
  required?: boolean;
  id?: string;
  invalid?: boolean;
  describedBy?: string;
  maxDate?: string;
}) {
  const controlledEnd = value !== undefined;
  const controlledStart = startValue !== undefined;

  const initialEnd = splitValue(value ?? defaultValue);
  const initialStart = splitValue(startValue ?? defaultStartValue);
  const initialDateValue = initialEnd.date || initialStart.date;
  const initialDate =
    parseDateKey(initialDateValue) ?? parseDateKey(vnTodayKey()) ?? new Date();

  const [internalDate, setInternalDate] = useState(initialDateValue);
  const [internalStartTime, setInternalStartTime] = useState(
    initialStart.date ? initialStart.time : ""
  );
  const [internalEndTime, setInternalEndTime] = useState(
    initialEnd.date ? initialEnd.time : "17:00"
  );

  const parsedEndProp = splitValue(value ?? "");
  const parsedStartProp = splitValue(startValue ?? "");

  const date = controlledEnd
    ? parsedEndProp.date || (controlledStart ? parsedStartProp.date : "")
    : internalDate;
  const startTime = controlledStart
    ? parsedStartProp.date
      ? parsedStartProp.time
      : ""
    : internalStartTime;
  const endTime = controlledEnd
    ? parsedEndProp.date
      ? parsedEndProp.time
      : "17:00"
    : internalEndTime;

  const [draftDate, setDraftDate] = useState(date);
  const [draftStartTime, setDraftStartTime] = useState(startTime);
  const [draftEndTime, setDraftEndTime] = useState(endTime);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [calendarMonth, setCalendarMonth] = useState(
    new Date(initialDate.getFullYear(), initialDate.getMonth(), 1, 12)
  );
  const [focusedDate, setFocusedDate] = useState(initialDateValue || vnTodayKey());
  const [feedback, setFeedback] = useState("");
  const labelId = useId();
  const pickerId = useId();
  const pickerRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const popoverStyle = useFloatingPosition(
    pickerOpen,
    pickerRef,
    popoverRef,
    dateOnly ? 328 : 336,
    [calendarMonth, feedback, Boolean(draftStartTime)]
  );

  function closePicker(restoreFocus = false) {
    setPickerOpen(false);
    setFeedback("");
    if (restoreFocus) requestAnimationFrame(() => triggerRef.current?.focus());
  }
  useDismissPopover(pickerOpen, pickerRef, popoverRef, closePicker);

  function openPicker() {
    const activeDate = parseDateKey(date) ?? parseDateKey(vnTodayKey()) ?? new Date();
    setDraftDate(date);
    setDraftStartTime(startTime);
    setDraftEndTime(endTime || "17:00");
    setCalendarMonth(new Date(activeDate.getFullYear(), activeDate.getMonth(), 1, 12));
    setFocusedDate(date || vnTodayKey());
    setFeedback("");
    setPickerOpen(true);
    requestAnimationFrame(() =>
      requestAnimationFrame(() =>
        popoverRef.current
          ?.querySelector<HTMLButtonElement>(`[data-date="${date || vnTodayKey()}"]`)
          ?.focus()
      )
    );
  }

  function applyDraft() {
    if (maxDate && draftDate > maxDate) return;
    if (!controlledEnd) setInternalDate(draftDate);
    if (draftDate) {
      if (!controlledStart) setInternalStartTime(draftStartTime);
      if (!controlledEnd) setInternalEndTime(draftEndTime);
      onChange?.(dateOnly ? draftDate : composeValue(draftDate, draftEndTime));
      onStartChange?.(composeValue(draftDate, draftStartTime));
    } else {
      if (!controlledStart) setInternalStartTime("");
      onChange?.("");
      onStartChange?.("");
    }
    closePicker(true);
  }

  function stepStart(amount: -1 | 1) {
    const currentStart = Math.max(
      0,
      HALF_HOUR_SLOTS.indexOf(nearestHalfHourSlot(draftStartTime || "09:00"))
    );
    const currentEnd = Math.max(
      currentStart + 1,
      HALF_HOUR_SLOTS.indexOf(nearestHalfHourSlot(draftEndTime))
    );
    const duration = Math.max(1, currentEnd - currentStart);
    const nextStart = Math.min(HALF_HOUR_SLOTS.length - 2, Math.max(0, currentStart + amount));
    const desiredEnd = nextStart + duration;
    const nextEnd = Math.min(HALF_HOUR_SLOTS.length - 1, desiredEnd);
    setDraftStartTime(HALF_HOUR_SLOTS[nextStart]);
    setDraftEndTime(HALF_HOUR_SLOTS[nextEnd]);
    setFeedback(
      desiredEnd === nextEnd
        ? `Giờ kết thúc tự đổi để giữ thời lượng ${formatDurationSlots(duration)}.`
        : "Giờ kết thúc đã đặt thành 23:30; thời lượng được rút ngắn."
    );
  }

  function changeStart(nextValue: string) {
    const oldStart = Math.max(
      0,
      HALF_HOUR_SLOTS.indexOf(nearestHalfHourSlot(draftStartTime || "09:00"))
    );
    const oldEnd = Math.max(
      oldStart + 1,
      HALF_HOUR_SLOTS.indexOf(nearestHalfHourSlot(draftEndTime))
    );
    const duration = Math.max(1, oldEnd - oldStart);
    const nextStart = Math.min(
      HALF_HOUR_SLOTS.length - 2,
      Math.max(0, HALF_HOUR_SLOTS.indexOf(nextValue))
    );
    const nextEnd = Math.min(HALF_HOUR_SLOTS.length - 1, nextStart + duration);
    setDraftStartTime(HALF_HOUR_SLOTS[nextStart]);
    setDraftEndTime(HALF_HOUR_SLOTS[nextEnd]);
    setFeedback(`Giờ kết thúc tự đổi để giữ thời lượng ${formatDurationSlots(duration)}.`);
  }

  function stepEnd(amount: -1 | 1) {
    const startIndex = draftStartTime
      ? HALF_HOUR_SLOTS.indexOf(nearestHalfHourSlot(draftStartTime))
      : -1;
    const currentEnd = Math.max(0, HALF_HOUR_SLOTS.indexOf(nearestHalfHourSlot(draftEndTime)));
    const nextEnd = Math.min(HALF_HOUR_SLOTS.length - 1, Math.max(startIndex + 1, currentEnd + amount));
    if (nextEnd === currentEnd && amount < 0 && startIndex >= 0) {
      setFeedback("Giờ kết thúc phải sau giờ bắt đầu.");
      return;
    }
    setDraftEndTime(HALF_HOUR_SLOTS[nextEnd]);
    setFeedback("");
  }

  function changeEnd(nextValue: string) {
    if (draftStartTime && nextValue <= draftStartTime) {
      setFeedback("Giờ kết thúc phải sau giờ bắt đầu.");
      return;
    }
    setDraftEndTime(nextValue);
    setFeedback("");
  }

  function enableStartTime() {
    const endIndex = HALF_HOUR_SLOTS.indexOf(nearestHalfHourSlot(draftEndTime));
    const startIndex = endIndex > 0 ? Math.max(0, endIndex - 2) : HALF_HOUR_SLOTS.indexOf("09:00");
    setDraftStartTime(HALF_HOUR_SLOTS[Math.max(0, startIndex)] ?? "09:00");
    setFeedback("");
  }

  const durationSlots = useMemo(() => {
    if (!draftStartTime) return 0;
    const s = HALF_HOUR_SLOTS.indexOf(nearestHalfHourSlot(draftStartTime));
    const e = HALF_HOUR_SLOTS.indexOf(nearestHalfHourSlot(draftEndTime));
    return e > s ? e - s : 0;
  }, [draftStartTime, draftEndTime]);

  const timeSummary = date
    ? startTime
      ? `${startTime} – ${endTime}`
      : `Hạn chót ${endTime}`
    : "Chọn ngày và giờ hoàn thành";

  return (
    <div className={className}>
      {name && (
        <input
          type="hidden"
          name={name}
          value={dateOnly ? date : composeValue(date, endTime)}
        />
      )}
      {startName && (
        <input type="hidden" name={startName} value={composeValue(date, startTime)} />
      )}
      <div className="mb-1.5 flex items-center justify-between gap-3">
        <span
          id={labelId}
          className={dateOnly ? "tf-label !mb-0" : "text-xs font-medium text-zinc-600"}
        >
          {label}
        </span>
        {!required && <span className="text-[11px] text-zinc-400">Không bắt buộc</span>}
      </div>

      <div
        ref={pickerRef}
        className="relative"
        data-floating-layer
        data-open={pickerOpen ? "true" : undefined}
      >
        <button
          ref={triggerRef}
          id={id}
          type="button"
          onClick={() => (pickerOpen ? closePicker() : openPicker())}
          className={`tf-deadline-control flex w-full items-center text-left active:scale-[0.99] ${
            compact ? "min-h-10" : "min-h-11"
          }`}
          aria-labelledby={labelId}
          {...(dateOnly
            ? {
                role: "combobox" as const,
                "aria-invalid": invalid || undefined,
                "aria-required": required || undefined,
              }
            : {})}
          style={invalid ? { borderColor: "var(--danger)" } : undefined}
          aria-describedby={describedBy}
          aria-controls={pickerOpen ? pickerId : undefined}
          aria-haspopup="dialog"
          aria-expanded={pickerOpen}
        >
          <CalendarDays
            size={16}
            className={`ml-3 shrink-0 transition-colors ${
              date ? "text-brand-700" : "text-zinc-400"
            }`}
            aria-hidden="true"
          />
          <span className="min-w-0 flex-1 px-2.5 py-1">
            <span
              className={`block truncate text-sm ${
                dateOnly ? "font-medium" : "font-medium"
              } tabular-nums ${date ? "text-zinc-800" : "text-zinc-400"}`}
            >
              {formatVnDate(date) || "Chọn ngày"}
            </span>
            {!dateOnly && (
              <span className="block truncate text-[11px] tabular-nums text-zinc-400">
                {timeSummary}
              </span>
            )}
          </span>
          <ChevronDown
            size={15}
            className={`mr-3 shrink-0 text-zinc-400 transition-transform duration-150 ${
              pickerOpen ? "rotate-180 text-zinc-600" : ""
            }`}
            aria-hidden="true"
          />
        </button>
      </div>

      {pickerOpen &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={popoverRef}
            id={pickerId}
            role="dialog"
            aria-label={dateOnly ? `Chọn ${label.toLowerCase()}` : "Chọn hạn chót"}
            data-floating-layer
            onKeyDown={(event) => trapPopoverFocus(event, popoverRef.current)}
            style={popoverStyle}
            className="tf-scheduling-popover fixed z-[100] overflow-y-auto overscroll-contain"
          >
            <div className="p-3.5">
              <CalendarGrid
                month={calendarMonth}
                start={draftDate}
                end=""
                focused={focusedDate}
                max={maxDate}
                showInputRow
                onMonthChange={setCalendarMonth}
                onFocusChange={setFocusedDate}
                onSelect={(nextValue) => {
                  setDraftDate(nextValue);
                  setFocusedDate(nextValue);
                  setFeedback("");
                }}
              />
            </div>

            {!dateOnly && (
              <div className="border-t border-zinc-100 bg-zinc-50/75 px-3.5 py-2.5">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.04em] text-zinc-400">
                    <Clock size={12} aria-hidden="true" />
                    Thời gian
                  </span>
                  {durationSlots > 0 && (
                    <span className="rounded-full bg-brand-100/80 px-2 py-0.5 text-[10.5px] font-semibold tabular-nums text-brand-800">
                      {formatDurationSlots(durationSlots)}
                    </span>
                  )}
                </div>
                {draftStartTime ? (
                  <div className="grid grid-cols-2 gap-2">
                    <TimeStepper
                      label="Bắt đầu"
                      value={draftStartTime}
                      optional
                      onClear={() => {
                        setDraftStartTime("");
                        setFeedback("");
                      }}
                      onStep={stepStart}
                      onChange={changeStart}
                    />
                    <TimeStepper
                      label="Kết thúc"
                      value={draftEndTime}
                      minExclusive={draftStartTime}
                      onStep={stepEnd}
                      onChange={changeEnd}
                    />
                  </div>
                ) : (
                  <div>
                    <TimeStepper
                      layout="inline"
                      label="Hạn chót"
                      value={draftEndTime}
                      onStep={stepEnd}
                      onChange={changeEnd}
                    />
                    <button
                      type="button"
                      onClick={enableStartTime}
                      className="mt-2 inline-flex min-h-8 w-full items-center justify-center gap-1.5 rounded-[8px] border border-dashed border-zinc-200/90 bg-white px-2.5 text-zinc-600 transition-[background-color,border-color,color,transform] duration-150 hover:border-brand-300 hover:bg-brand-50 hover:text-brand-800 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-brand-500"
                    >
                      <Plus size={13} aria-hidden="true" />
                      <span className="text-[11.5px] font-semibold">Thêm giờ bắt đầu</span>
                    </button>
                  </div>
                )}
                <div aria-live="polite">
                  {feedback && (
                    <p className="mt-2 text-[10.5px] leading-4 text-zinc-500">{feedback}</p>
                  )}
                </div>
              </div>
            )}

            <div className="sticky bottom-0 z-10 flex items-center gap-2 border-t border-zinc-200/80 bg-white/95 px-3.5 py-2.5 backdrop-blur-xs">
              {!required && (draftDate || date) && (
                <button
                  type="button"
                  onClick={() => {
                    setDraftDate("");
                    setFeedback("");
                  }}
                  className="mr-auto rounded-lg px-2 py-1.5 text-zinc-500 transition-colors hover:bg-red-50 hover:text-red-600 focus-visible:outline-2 focus-visible:outline-brand-500"
                >
                  <span className="text-xs font-medium">Xóa hạn</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => closePicker(true)}
                className="inline-flex h-9 flex-1 items-center justify-center rounded-lg border border-zinc-200/90 bg-white text-zinc-700 shadow-[0_1px_2px_rgb(16_24_40_/_0.05)] transition-colors hover:bg-zinc-50 focus-visible:outline-2 focus-visible:outline-brand-500"
              >
                <span className="text-[13px] font-semibold leading-none">Hủy</span>
              </button>
              <button
                type="button"
                disabled={required && !draftDate}
                onClick={applyDraft}
                className="inline-flex h-9 flex-1 items-center justify-center rounded-lg bg-brand-400 text-zinc-950 shadow-[0_1px_2px_rgba(115,148,25,0.24)] transition-[background-color,transform] hover:bg-brand-500 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500"
              >
                <span className="text-[13px] font-semibold leading-none">Áp dụng</span>
              </button>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
