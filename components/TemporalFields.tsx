"use client";

import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  CalendarDays,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Minus,
  Plus,
  X,
} from "lucide-react";

const WEEKDAYS = ["T2", "T3", "T4", "T5", "T6", "T7", "CN"];
export const HALF_HOUR_SLOTS = Array.from({ length: 48 }, (_, index) => {
  const hour = String(Math.floor(index / 2)).padStart(2, "0");
  return `${hour}:${index % 2 ? "30" : "00"}`;
});

type Position = {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
  ready: boolean;
};

function pad(value: number) {
  return String(value).padStart(2, "0");
}

export function parseDateKey(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12);
  return date.getFullYear() === Number(match[1]) &&
    date.getMonth() === Number(match[2]) - 1 &&
    date.getDate() === Number(match[3])
    ? date
    : null;
}

export function parseFlexibleDateInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(trimmed);
  if (iso) {
    const key = `${iso[1]}-${pad(Number(iso[2]))}-${pad(Number(iso[3]))}`;
    return parseDateKey(key) ? key : null;
  }
  const vn = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(trimmed);
  if (vn) {
    const key = `${vn[3]}-${pad(Number(vn[2]))}-${pad(Number(vn[1]))}`;
    return parseDateKey(key) ? key : null;
  }
  return null;
}

export function dateKeyFromDate(date: Date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function formatVnDate(value: string) {
  const date = parseDateKey(value);
  return date
    ? new Intl.DateTimeFormat("vi-VN", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
      }).format(date)
    : "";
}

function formatMonthTitle(date: Date) {
  return `Tháng ${date.getMonth() + 1}, ${date.getFullYear()}`;
}

function addMonths(month: Date, delta: number) {
  return new Date(month.getFullYear(), month.getMonth() + delta, 1, 12);
}

function startOfGrid(month: Date) {
  const start = new Date(month.getFullYear(), month.getMonth(), 1, 12);
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  return start;
}

export function vnTodayKey() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export function formatDurationSlots(slots: number) {
  const minutes = Math.max(1, slots) * 30;
  if (minutes < 60) return `${minutes} phút`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 ? `${hours}g ${minutes % 60}p` : `${hours} giờ`;
}

function inRange(value: string, start: string, end: string) {
  return Boolean(start && end && value > start && value < end);
}

export function nearestHalfHourSlot(value: string) {
  const [hourText = "09", minuteText = "00"] = value.split(":");
  const hour = Math.min(23, Math.max(0, Number(hourText) || 0));
  const minute = Number(minuteText) >= 30 ? "30" : "00";
  return `${pad(hour)}:${minute}`;
}

export type DateRangePreset = {
  id: string;
  label: string;
  start: string;
  end: string;
};

export function getDefaultRangePresets(todayStr = vnTodayKey()): DateRangePreset[] {
  const now = parseDateKey(todayStr) ?? new Date();
  const y = now.getFullYear();
  const m = now.getMonth();
  const d = now.getDate();

  const shiftDays = (delta: number) => {
    const dt = new Date(y, m, d + delta, 12);
    return dateKeyFromDate(dt);
  };

  const weekdayOffset = (now.getDay() + 6) % 7; // Mon=0..Sun=6
  const thisWeekStart = shiftDays(-weekdayOffset);
  const thisWeekEnd = shiftDays(6 - weekdayOffset);
  const lastWeekStart = shiftDays(-weekdayOffset - 7);
  const lastWeekEnd = shiftDays(-weekdayOffset - 1);

  const thisMonthStart = dateKeyFromDate(new Date(y, m, 1, 12));
  const thisMonthEnd = dateKeyFromDate(new Date(y, m + 1, 0, 12));
  const lastMonthStart = dateKeyFromDate(new Date(y, m - 1, 1, 12));
  const lastMonthEnd = dateKeyFromDate(new Date(y, m, 0, 12));

  const thisYearStart = `${y}-01-01`;
  const thisYearEnd = `${y}-12-31`;
  const lastYearStart = `${y - 1}-01-01`;
  const lastYearEnd = `${y - 1}-12-31`;

  return [
    { id: "today", label: "Hôm nay", start: todayStr, end: todayStr },
    { id: "yesterday", label: "Hôm qua", start: shiftDays(-1), end: shiftDays(-1) },
    { id: "this-week", label: "Tuần này", start: thisWeekStart, end: thisWeekEnd },
    { id: "last-week", label: "Tuần trước", start: lastWeekStart, end: lastWeekEnd },
    { id: "this-month", label: "Tháng này", start: thisMonthStart, end: thisMonthEnd },
    { id: "last-month", label: "Tháng trước", start: lastMonthStart, end: lastMonthEnd },
    { id: "this-year", label: "Năm nay", start: thisYearStart, end: thisYearEnd },
    { id: "last-year", label: "Năm trước", start: lastYearStart, end: lastYearEnd },
  ];
}

export function useFloatingPosition(
  open: boolean,
  triggerRef: RefObject<HTMLElement | null>,
  popoverRef: RefObject<HTMLElement | null>,
  width: number,
  dependencies: unknown[] = []
) {
  const [position, setPosition] = useState<Position>({
    top: 16,
    left: 16,
    width,
    maxHeight: 0,
    ready: false,
  });

  useLayoutEffect(() => {
    if (!open) return;
    function update() {
      const trigger = triggerRef.current;
      const popover = popoverRef.current;
      if (!trigger || !popover) return;
      const padding = 16;
      const gap = 8;
      const viewportWidth = window.innerWidth;
      const viewportHeight = window.innerHeight;
      const actualWidth = Math.min(width, viewportWidth - padding * 2);
      const naturalHeight = popover.scrollHeight;
      const rect = trigger.getBoundingClientRect();

      if (viewportWidth < 640) {
        const maxHeight = viewportHeight - padding * 2;
        setPosition({
          top: viewportHeight - padding - Math.min(naturalHeight, maxHeight),
          left: padding,
          width: actualWidth,
          maxHeight,
          ready: true,
        });
        return;
      }

      const below = viewportHeight - rect.bottom - gap - padding;
      const above = rect.top - gap - padding;
      const openAbove = naturalHeight > below && (naturalHeight <= above || above > below);
      const maxHeight = Math.max(0, openAbove ? above : below);
      const height = Math.min(naturalHeight, maxHeight);
      const preferredLeft =
        rect.left + actualWidth <= viewportWidth - padding
          ? rect.left
          : rect.right - actualWidth;
      const left = Math.min(
        viewportWidth - padding - actualWidth,
        Math.max(padding, preferredLeft)
      );
      setPosition({
        top: openAbove ? Math.max(padding, rect.top - gap - height) : rect.bottom + gap,
        left,
        width: actualWidth,
        maxHeight,
        ready: true,
      });
    }

    update();
    const observer = new ResizeObserver(update);
    if (popoverRef.current) observer.observe(popoverRef.current);
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
    // dependencies intentionally let callers reposition after content changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, width, ...dependencies]);

  return {
    top: position.top,
    left: position.left,
    width: position.width,
    maxHeight: position.maxHeight || undefined,
    visibility: position.ready ? "visible" : "hidden",
  } satisfies CSSProperties;
}

export function useDismissPopover(
  open: boolean,
  triggerRef: RefObject<HTMLElement | null>,
  popoverRef: RefObject<HTMLElement | null>,
  close: (restoreFocus?: boolean) => void
) {
  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      const target = event.target as Node;
      if (target instanceof Element && target.closest('[data-time-menu="true"]')) {
        return;
      }
      if (!triggerRef.current?.contains(target) && !popoverRef.current?.contains(target)) {
        close(false);
      }
    }
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        close(true);
      }
    }
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open, triggerRef, popoverRef, close]);
}

export function trapPopoverFocus(
  event: ReactKeyboardEvent<HTMLDivElement>,
  container: HTMLDivElement | null
) {
  if (event.key !== "Tab" || !container) return;
  const items = Array.from(
    container.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )
  );
  if (!items.length) return;
  const first = items[0];
  const last = items[items.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

export function DateChipInput({
  value,
  onCommit,
  placeholder = "dd/mm/yyyy",
  ariaLabel,
  min,
  max,
  className = "",
}: {
  value: string;
  onCommit: (nextDateKey: string) => void;
  placeholder?: string;
  ariaLabel: string;
  min?: string;
  max?: string;
  className?: string;
}) {
  const [text, setText] = useState(() => formatVnDate(value));
  const [prevValue, setPrevValue] = useState(value);
  if (value !== prevValue) {
    setPrevValue(value);
    setText(formatVnDate(value));
  }

  function tryCommit() {
    const parsed = parseFlexibleDateInput(text);
    if (parsed === null) {
      setText(formatVnDate(value));
      return;
    }
    if (parsed && ((min && parsed < min) || (max && parsed > max))) {
      setText(formatVnDate(value));
      return;
    }
    onCommit(parsed);
    setText(formatVnDate(parsed));
  }

  return (
    <input
      type="text"
      inputMode="numeric"
      value={text}
      placeholder={placeholder}
      aria-label={ariaLabel}
      onChange={(event) => setText(event.target.value)}
      onBlur={tryCommit}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          tryCommit();
        }
      }}
      className={`tf-date-chip-input h-9 w-full px-2.5 text-center tabular-nums placeholder:text-zinc-400 ${className}`}
    />
  );
}

export function CalendarGrid({
  month,
  start,
  end,
  focused,
  min,
  max,
  selectingEnd = false,
  maxEndYearOfStart = false,
  highlightedDates,
  hidePrev = false,
  hideNext = false,
  showInputRow = false,
  onMonthChange,
  onFocusChange,
  onSelect,
}: {
  month: Date;
  start: string;
  end: string;
  focused: string;
  min?: string;
  max?: string;
  selectingEnd?: boolean;
  maxEndYearOfStart?: boolean;
  highlightedDates?: string[];
  hidePrev?: boolean;
  hideNext?: boolean;
  showInputRow?: boolean;
  onMonthChange: (month: Date) => void;
  onFocusChange: (value: string) => void;
  onSelect: (value: string) => void;
}) {
  const gridRef = useRef<HTMLDivElement>(null);
  const days = useMemo(() => {
    const first = startOfGrid(month);
    return Array.from({ length: 42 }, (_, index) => {
      const day = new Date(first);
      day.setDate(first.getDate() + index);
      return day;
    });
  }, [month]);
  const highlightedSet = useMemo(() => new Set(highlightedDates ?? []), [highlightedDates]);
  const today = vnTodayKey();
  const todayDisabled = Boolean((min && today < min) || (max && today > max));
  const hasRange = Boolean(start && end && end !== start);

  function moveFocus(current: Date, amount: number) {
    const next = new Date(current);
    next.setDate(current.getDate() + amount);
    const value = dateKeyFromDate(next);
    onFocusChange(value);
    onMonthChange(new Date(next.getFullYear(), next.getMonth(), 1, 12));
    requestAnimationFrame(() => {
      gridRef.current?.querySelector<HTMLButtonElement>(`[data-date="${value}"]`)?.focus();
    });
  }

  function jumpToToday() {
    const todayDate = parseDateKey(today);
    if (!todayDate) return;
    onMonthChange(new Date(todayDate.getFullYear(), todayDate.getMonth(), 1, 12));
    onFocusChange(today);
    if (!todayDisabled) {
      onSelect(today);
    } else {
      requestAnimationFrame(() => {
        gridRef.current?.querySelector<HTMLButtonElement>(`[data-date="${today}"]`)?.focus();
      });
    }
  }

  function keydown(event: ReactKeyboardEvent<HTMLButtonElement>, day: Date) {
    const offset = (day.getDay() + 6) % 7;
    const movements: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -7,
      ArrowDown: 7,
      Home: -offset,
      End: 6 - offset,
    };
    if (event.key in movements) {
      event.preventDefault();
      moveFocus(day, movements[event.key]);
    } else if (event.key === "PageUp" || event.key === "PageDown") {
      event.preventDefault();
      const next = new Date(day);
      next.setMonth(day.getMonth() + (event.key === "PageUp" ? -1 : 1));
      moveFocus(next, 0);
    }
  }

  return (
    <div>
      {/* Untitled UI symmetric header: <  Tháng 12, 2026  > */}
      <div className="flex items-center justify-between gap-2">
        {hidePrev ? (
          <span className="size-8 shrink-0" aria-hidden="true" />
        ) : (
          <button
            type="button"
            onClick={() => onMonthChange(addMonths(month, -1))}
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900 active:scale-[0.96] focus-visible:outline-2 focus-visible:outline-brand-500"
            aria-label="Tháng trước"
          >
            <ChevronLeft size={16} aria-hidden="true" />
          </button>
        )}
        <p className="text-[14px] font-semibold tracking-[-0.01em] text-zinc-900">
          {formatMonthTitle(month)}
        </p>
        {hideNext ? (
          <span className="size-8 shrink-0" aria-hidden="true" />
        ) : (
          <button
            type="button"
            onClick={() => onMonthChange(addMonths(month, 1))}
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900 active:scale-[0.96] focus-visible:outline-2 focus-visible:outline-brand-500"
            aria-label="Tháng sau"
          >
            <ChevronRight size={16} aria-hidden="true" />
          </button>
        )}
      </div>

      {/* Untitled UI [ Date input ] [ Today ] row */}
      {showInputRow && (
        <div className="mt-3 flex items-center gap-2">
          <DateChipInput
            value={start}
            min={min}
            max={max}
            ariaLabel="Nhập ngày (dd/mm/yyyy)"
            onCommit={(nextKey) => {
              if (!nextKey) return;
              const parsed = parseDateKey(nextKey);
              if (parsed) {
                onMonthChange(new Date(parsed.getFullYear(), parsed.getMonth(), 1, 12));
              }
              onFocusChange(nextKey);
              onSelect(nextKey);
            }}
            className="min-w-0 flex-1 !text-left"
          />
          <button
            type="button"
            onClick={jumpToToday}
            disabled={todayDisabled}
            className="inline-flex h-9 shrink-0 items-center justify-center whitespace-nowrap rounded-lg border border-zinc-200/90 bg-white px-3 text-zinc-700 shadow-[0_1px_2px_rgb(16_24_40_/_0.05)] transition-colors hover:bg-zinc-50 hover:text-zinc-950 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-brand-500"
          >
            <span className="text-[12.5px] font-semibold leading-none">Hôm nay</span>
          </button>
        </div>
      )}

      {/* Day Grid — Untitled UI rounded-full cells */}
      <div
        ref={gridRef}
        className="mt-2.5 grid grid-cols-7 gap-y-0.5 text-center"
        role="grid"
        aria-label={formatMonthTitle(month)}
      >
        {WEEKDAYS.map((weekday) => (
          <span
            key={weekday}
            role="columnheader"
            className="flex h-7 items-center justify-center text-[11.5px] font-medium text-zinc-500"
          >
            {weekday}
          </span>
        ))}
        {days.map((day, index) => {
          const value = dateKeyFromDate(day);
          const col = index % 7;
          const isStart = value === start;
          const isEnd = value === end;
          const selected = isStart || isEnd;
          const between = inRange(value, start, end);
          const isToday = value === today;
          const isHighlighted = highlightedSet.has(value);
          const outside = day.getMonth() !== month.getMonth();
          const afterStartYear = Boolean(
            selectingEnd &&
              maxEndYearOfStart &&
              start &&
              value > start &&
              value.slice(0, 4) !== start.slice(0, 4)
          );
          const disabled = Boolean(
            (min && value < min) || (max && value > max) || afterStartYear
          );

          const cellBg = between
            ? `bg-brand-50 ${col === 0 ? "rounded-l-full" : ""} ${col === 6 ? "rounded-r-full" : ""}`
            : hasRange && isStart
              ? "bg-gradient-to-r from-transparent from-50% to-brand-50 to-50%"
              : hasRange && isEnd
                ? "bg-gradient-to-l from-transparent from-50% to-brand-50 to-50%"
                : "";

          const buttonShape = selected
            ? "rounded-full bg-brand-400 font-semibold text-zinc-950 shadow-[0_1px_2px_rgba(115,148,25,0.28)]"
            : between
              ? "rounded-full font-medium text-brand-900 hover:bg-brand-100/90"
              : isToday
                ? "rounded-full bg-zinc-100 font-semibold text-zinc-950 hover:bg-zinc-200/80"
                : outside
                  ? "rounded-full font-normal text-zinc-300 hover:bg-zinc-100/70 hover:text-zinc-500"
                  : "rounded-full font-normal text-zinc-700 hover:bg-zinc-100 hover:text-zinc-950";

          return (
            <div key={value} className={`flex items-center justify-center ${cellBg}`}>
              <button
                type="button"
                data-date={value}
                role="gridcell"
                tabIndex={value === focused ? 0 : -1}
                disabled={disabled}
                onFocus={() => onFocusChange(value)}
                onKeyDown={(event) => keydown(event, day)}
                onClick={() => onSelect(value)}
                className={`relative inline-flex size-8 items-center justify-center tabular-nums transition-[background-color,color,transform] duration-150 active:scale-[0.95] focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-500 disabled:cursor-not-allowed disabled:text-zinc-300/75 disabled:hover:bg-transparent ${buttonShape}`}
                aria-label={new Intl.DateTimeFormat("vi-VN", {
                  weekday: "long",
                  day: "numeric",
                  month: "long",
                  year: "numeric",
                }).format(day)}
                aria-selected={selected || between}
              >
                <span className="text-[12.5px] leading-none">{day.getDate()}</span>
                {(isToday || isHighlighted) && (
                  <span
                    className={`absolute bottom-1 size-1 rounded-full ${
                      selected ? "bg-zinc-900/75" : "bg-brand-600"
                    }`}
                    aria-hidden="true"
                  />
                )}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function TimeStepper({
  label,
  value,
  minExclusive,
  optional,
  onStep,
  onChange,
  onClear,
  layout = "stacked",
}: {
  label: string;
  value: string;
  minExclusive?: string;
  optional?: boolean;
  onStep: (amount: -1 | 1) => void;
  onChange: (value: string) => void;
  onClear?: () => void;
  layout?: "stacked" | "inline";
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const triggerBtnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const [menuPos, setMenuPos] = useState<{ top: number; left: number; width: number; ready: boolean }>({
    top: 0,
    left: 0,
    width: 120,
    ready: false,
  });

  const slots = useMemo(
    () => (value && !HALF_HOUR_SLOTS.includes(value) ? [value, ...HALF_HOUR_SLOTS] : HALF_HOUR_SLOTS),
    [value]
  );

  useLayoutEffect(() => {
    if (!menuOpen) return;
    function positionMenu() {
      const trigger = triggerBtnRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const width = Math.max(116, Math.round(rect.width));
      const maxH = 224;
      const gap = 6;
      const spaceBelow = window.innerHeight - rect.bottom - gap - 12;
      const openAbove = spaceBelow < maxH && rect.top - gap - 12 > spaceBelow;
      const top = openAbove
        ? Math.max(12, rect.top - gap - Math.min(maxH, rect.top - gap - 12))
        : rect.bottom + gap;
      const left = Math.min(
        window.innerWidth - width - 12,
        Math.max(12, rect.left + (rect.width - width) / 2)
      );
      setMenuPos({ top, left, width, ready: true });
    }
    positionMenu();
    window.addEventListener("resize", positionMenu);
    window.addEventListener("scroll", positionMenu, true);
    return () => {
      window.removeEventListener("resize", positionMenu);
      window.removeEventListener("scroll", positionMenu, true);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    requestAnimationFrame(() => {
      const activeEl = menuRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
      activeEl?.scrollIntoView({ block: "center" });
    });
    function onOutside(event: PointerEvent) {
      const target = event.target as Node;
      if (!triggerBtnRef.current?.contains(target) && !menuRef.current?.contains(target)) {
        setMenuOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        setMenuOpen(false);
        requestAnimationFrame(() => triggerBtnRef.current?.focus());
      }
    }
    document.addEventListener("pointerdown", onOutside, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onOutside, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [menuOpen]);

  const control = (
    <div className="grid grid-cols-[1.875rem_minmax(0,1fr)_1.875rem] items-center rounded-lg border border-zinc-200/90 bg-white shadow-[0_1px_2px_rgb(16_24_40_/_0.04)] transition-[border-color,box-shadow] focus-within:border-brand-500 focus-within:ring-2 focus-within:ring-brand-400/20">
      <button
        type="button"
        onClick={() => onStep(-1)}
        className="inline-flex h-8 items-center justify-center rounded-l-[7px] text-zinc-400 transition-[background-color,color,transform] duration-150 hover:bg-zinc-100 hover:text-zinc-800 active:scale-[0.95] focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-brand-500"
        aria-label={`Giảm ${label.toLowerCase()} 30 phút`}
      >
        <Minus size={13} aria-hidden="true" />
      </button>
      <button
        ref={triggerBtnRef}
        type="button"
        onClick={() => setMenuOpen((prev) => !prev)}
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={menuOpen}
        aria-controls={menuOpen ? menuId : undefined}
        className={`flex h-8 min-w-0 items-center justify-center gap-1 border-x border-zinc-100 px-1.5 transition-colors hover:bg-zinc-50 focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-brand-500 ${
          menuOpen ? "bg-brand-50/60" : ""
        }`}
      >
        <span className="text-[12.5px] font-semibold leading-none tabular-nums text-zinc-800">
          {value}
        </span>
        <ChevronDown
          size={12}
          className={`shrink-0 text-zinc-400 transition-transform duration-150 ${
            menuOpen ? "rotate-180 text-zinc-700" : ""
          }`}
          aria-hidden="true"
        />
      </button>
      <button
        type="button"
        onClick={() => onStep(1)}
        className="inline-flex h-8 items-center justify-center rounded-r-[7px] text-zinc-400 transition-[background-color,color,transform] duration-150 hover:bg-zinc-100 hover:text-zinc-800 active:scale-[0.95] focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-brand-500"
        aria-label={`Tăng ${label.toLowerCase()} 30 phút`}
      >
        <Plus size={13} aria-hidden="true" />
      </button>

      {menuOpen &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={menuRef}
            id={menuId}
            role="listbox"
            aria-label={`Chọn ${label.toLowerCase()}`}
            data-time-menu="true"
            data-floating-layer
            style={{
              top: menuPos.top,
              left: menuPos.left,
              width: menuPos.width,
              visibility: menuPos.ready ? "visible" : "hidden",
            }}
            className="tf-scheduling-popover fixed z-[120] max-h-[224px] overflow-y-auto overscroll-contain !rounded-xl p-1"
          >
            {slots.map((slot) => {
              const disabled = Boolean(minExclusive && slot <= minExclusive);
              const selected = slot === value;
              return (
                <button
                  key={slot}
                  type="button"
                  role="option"
                  disabled={disabled}
                  aria-selected={selected}
                  onClick={() => {
                    onChange(slot);
                    setMenuOpen(false);
                    requestAnimationFrame(() => triggerBtnRef.current?.focus());
                  }}
                  className={`flex h-8 w-full items-center justify-between rounded-lg px-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-brand-500 disabled:cursor-not-allowed disabled:opacity-35 ${
                    selected
                      ? "bg-brand-50 text-brand-900"
                      : "text-zinc-700 hover:bg-zinc-100 hover:text-zinc-950"
                  }`}
                >
                  <span
                    className={`text-[12.5px] leading-none tabular-nums ${
                      selected ? "font-semibold" : "font-medium"
                    }`}
                  >
                    {slot}
                  </span>
                  {selected && <Check size={13} className="shrink-0 text-brand-700" aria-hidden="true" />}
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </div>
  );

  if (layout === "inline") {
    return (
      <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-2.5">
        <span className="text-[11.5px] font-semibold text-zinc-600">{label}</span>
        {control}
      </div>
    );
  }

  return (
    <div>
      <div className="mb-1 flex h-5 items-center justify-between gap-1">
        <span className="text-[11px] font-semibold leading-none text-zinc-500">{label}</span>
        {optional && value && onClear && (
          <button
            type="button"
            onClick={onClear}
            className="inline-flex h-5 items-center gap-0.5 rounded px-1 text-zinc-400 transition-colors hover:bg-zinc-200/70 hover:text-zinc-700 focus-visible:outline-2 focus-visible:outline-brand-500"
            aria-label={`Bỏ ${label.toLowerCase()}`}
            title={`Bỏ ${label.toLowerCase()}`}
          >
            <X size={10} aria-hidden="true" />
            <span className="text-[10.5px] font-medium leading-none">Bỏ</span>
          </button>
        )}
      </div>
      {control}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Standalone Untitled UI Cards (CalendarCard & RangeCalendarCard)            */
/* -------------------------------------------------------------------------- */

export function CalendarCard({
  value,
  onChange,
  minDate,
  maxDate,
  highlightedDates,
  onApply,
  onCancel,
  className = "",
}: {
  value: string;
  onChange: (value: string) => void;
  minDate?: string;
  maxDate?: string;
  highlightedDates?: string[];
  onApply?: (value: string) => void;
  onCancel?: () => void;
  className?: string;
}) {
  const initial = parseDateKey(value) ?? parseDateKey(vnTodayKey()) ?? new Date();
  const [month, setMonth] = useState(new Date(initial.getFullYear(), initial.getMonth(), 1, 12));
  const [focused, setFocused] = useState(value || vnTodayKey());

  return (
    <div
      className={`w-[328px] max-w-full overflow-hidden rounded-2xl border border-zinc-200/90 bg-white shadow-[0_4px_16px_-4px_rgb(16_24_40_/_0.08)] ${className}`}
    >
      <div className="p-4">
        <CalendarGrid
          month={month}
          start={value}
          end=""
          focused={focused}
          min={minDate}
          max={maxDate}
          highlightedDates={highlightedDates}
          showInputRow
          onMonthChange={setMonth}
          onFocusChange={setFocused}
          onSelect={(next) => {
            onChange(next);
            setFocused(next);
          }}
        />
      </div>
      {(onApply || onCancel) && (
        <div className="grid grid-cols-2 gap-2.5 border-t border-zinc-200/80 p-3.5">
          <button
            type="button"
            onClick={() => onCancel?.()}
            className="inline-flex h-9 items-center justify-center rounded-lg border border-zinc-200/90 bg-white text-zinc-700 shadow-[0_1px_2px_rgb(16_24_40_/_0.05)] transition-colors hover:bg-zinc-50 hover:text-zinc-950 focus-visible:outline-2 focus-visible:outline-brand-500"
          >
            <span className="text-[13px] font-semibold leading-none">Hủy</span>
          </button>
          <button
            type="button"
            onClick={() => onApply?.(value)}
            className="inline-flex h-9 items-center justify-center rounded-lg bg-brand-400 text-zinc-950 shadow-[0_1px_2px_rgba(115,148,25,0.24)] transition-[background-color,transform] hover:bg-brand-500 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500"
          >
            <span className="text-[13px] font-semibold leading-none">Áp dụng</span>
          </button>
        </div>
      )}
    </div>
  );
}

export function RangeCalendarCard({
  startValue,
  endValue,
  onChange,
  minDate,
  maxDate,
  maxEndYearOfStart = false,
  showPresets = true,
  presets,
  onApply,
  onCancel,
  onClear,
  required = false,
  allowOpenEnd = true,
  className = "",
}: {
  startValue: string;
  endValue: string;
  onChange: (start: string, end: string) => void;
  minDate?: string;
  maxDate?: string;
  maxEndYearOfStart?: boolean;
  showPresets?: boolean;
  presets?: DateRangePreset[];
  onApply?: (start: string, end: string) => void;
  onCancel?: () => void;
  onClear?: () => void;
  required?: boolean;
  allowOpenEnd?: boolean;
  className?: string;
}) {
  const initial = parseDateKey(startValue) ?? parseDateKey(vnTodayKey()) ?? new Date();
  const [month, setMonth] = useState(new Date(initial.getFullYear(), initial.getMonth(), 1, 12));
  const [focused, setFocused] = useState(startValue || vnTodayKey());
  const [selectingEnd, setSelectingEnd] = useState(false);

  const allPresets = useMemo(() => presets ?? getDefaultRangePresets(), [presets]);
  const mobilePresets = useMemo(() => allPresets.slice(2, 5), [allPresets]);

  function isPresetDisabled(preset: DateRangePreset) {
    if (minDate && preset.start < minDate) return true;
    if (maxDate && preset.end > maxDate) return true;
    if (maxEndYearOfStart && preset.start.slice(0, 4) !== preset.end.slice(0, 4)) return true;
    return false;
  }

  function applyPreset(preset: DateRangePreset) {
    if (isPresetDisabled(preset)) return;
    onChange(preset.start, preset.end);
    setSelectingEnd(false);
    const parsed = parseDateKey(preset.start);
    if (parsed) setMonth(new Date(parsed.getFullYear(), parsed.getMonth(), 1, 12));
    setFocused(preset.start);
  }

  function handleSelectDay(value: string) {
    if (!selectingEnd || !startValue || endValue) {
      onChange(value, "");
      setSelectingEnd(true);
      return;
    }
    if (value < startValue) {
      onChange(value, "");
      return;
    }
    onChange(startValue, value);
    setSelectingEnd(false);
  }

  const nextMonth = addMonths(month, 1);

  return (
    <div
      className={`overflow-hidden rounded-2xl border border-zinc-200/90 bg-white shadow-[0_4px_16px_-4px_rgb(16_24_40_/_0.08)] ${className}`}
    >
      <div className="flex flex-col md:flex-row">
        {/* Desktop Untitled UI Presets Sidebar */}
        {showPresets && (
          <aside className="hidden w-[152px] shrink-0 flex-col gap-0.5 border-r border-zinc-200/80 p-3 md:flex">
            {allPresets.map((preset) => {
              const active = startValue === preset.start && endValue === preset.end;
              const disabled = isPresetDisabled(preset);
              return (
                <button
                  key={preset.id}
                  type="button"
                  disabled={disabled}
                  onClick={() => applyPreset(preset)}
                  className={`flex h-8 w-full items-center rounded-lg px-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-brand-500 disabled:cursor-not-allowed disabled:opacity-40 ${
                    active
                      ? "bg-brand-50 text-brand-900"
                      : "text-zinc-700 hover:bg-zinc-100 hover:text-zinc-950"
                  }`}
                >
                  <span className={`text-[12.5px] leading-none ${active ? "font-semibold" : "font-medium"}`}>
                    {preset.label}
                  </span>
                </button>
              );
            })}
          </aside>
        )}

        <div className="min-w-0 flex-1">
          {/* Mobile quick presets */}
          {showPresets && (
            <div className="flex gap-1.5 border-b border-zinc-100 px-3.5 py-2.5 md:hidden">
              {mobilePresets.map((preset) => {
                const active = startValue === preset.start && endValue === preset.end;
                const disabled = isPresetDisabled(preset);
                return (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={disabled}
                    onClick={() => applyPreset(preset)}
                    className={`flex h-8 flex-1 items-center justify-center rounded-lg border transition-colors disabled:opacity-40 ${
                      active
                        ? "border-brand-300 bg-brand-50 text-brand-900"
                        : "border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50"
                    }`}
                  >
                    <span className="text-[11.5px] font-semibold leading-none">{preset.label}</span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Dual Month Calendar on Desktop, Single Month on Mobile */}
          <div className="grid grid-cols-1 divide-zinc-200/80 md:grid-cols-2 md:divide-x">
            <div className="p-4">
              <CalendarGrid
                month={month}
                start={startValue}
                end={endValue}
                focused={focused}
                min={minDate}
                max={maxDate}
                selectingEnd={selectingEnd}
                maxEndYearOfStart={maxEndYearOfStart}
                hideNext
                onMonthChange={setMonth}
                onFocusChange={setFocused}
                onSelect={handleSelectDay}
              />
            </div>
            <div className="hidden p-4 md:block">
              <CalendarGrid
                month={nextMonth}
                start={startValue}
                end={endValue}
                focused={focused}
                min={minDate}
                max={maxDate}
                selectingEnd={selectingEnd}
                maxEndYearOfStart={maxEndYearOfStart}
                hidePrev
                onMonthChange={(m) => setMonth(addMonths(m, -1))}
                onFocusChange={setFocused}
                onSelect={handleSelectDay}
              />
            </div>
          </div>

          {/* Untitled UI Range Footer: [Start] – [End] on left, [Cancel] [Apply] on right */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-zinc-200/80 px-4 py-3">
            <div className="flex items-center gap-1.5">
              <DateChipInput
                value={startValue}
                min={minDate}
                max={maxDate}
                ariaLabel="Ngày bắt đầu"
                placeholder="Bắt đầu"
                onCommit={(nextStart) => {
                  if (!nextStart) {
                    onChange("", "");
                    return;
                  }
                  const nextEnd = endValue && endValue < nextStart ? nextStart : endValue;
                  onChange(nextStart, nextEnd);
                  const parsed = parseDateKey(nextStart);
                  if (parsed) setMonth(new Date(parsed.getFullYear(), parsed.getMonth(), 1, 12));
                }}
                className="!w-[110px]"
              />
              <span className="text-xs text-zinc-400">–</span>
              <DateChipInput
                value={endValue || (startValue && !allowOpenEnd ? startValue : "")}
                min={startValue || minDate}
                max={maxDate}
                ariaLabel="Ngày kết thúc"
                placeholder="Kết thúc"
                onCommit={(nextEnd) => {
                  if (!nextEnd) {
                    onChange(startValue, "");
                    return;
                  }
                  onChange(startValue || nextEnd, nextEnd);
                }}
                className="!w-[110px]"
              />
            </div>

            <div className="ml-auto flex items-center gap-2">
              {!required && onClear && (startValue || endValue) && (
                <button
                  type="button"
                  onClick={onClear}
                  className="inline-flex h-9 items-center rounded-lg px-2.5 text-zinc-500 transition-colors hover:bg-red-50 hover:text-red-600 focus-visible:outline-2 focus-visible:outline-brand-500"
                >
                  <span className="text-[12.5px] font-medium leading-none">Xóa</span>
                </button>
              )}
              {onCancel && (
                <button
                  type="button"
                  onClick={onCancel}
                  className="inline-flex h-9 items-center justify-center rounded-lg border border-zinc-200/90 bg-white px-3.5 text-zinc-700 shadow-[0_1px_2px_rgb(16_24_40_/_0.05)] transition-colors hover:bg-zinc-50 hover:text-zinc-950 focus-visible:outline-2 focus-visible:outline-brand-500"
                >
                  <span className="text-[13px] font-semibold leading-none">Hủy</span>
                </button>
              )}
              {onApply && (
                <button
                  type="button"
                  disabled={required && !startValue}
                  onClick={() => onApply(startValue, endValue)}
                  className="inline-flex h-9 items-center justify-center rounded-lg bg-brand-400 px-4 text-zinc-950 shadow-[0_1px_2px_rgba(115,148,25,0.24)] transition-[background-color,transform] hover:bg-brand-500 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500"
                >
                  <span className="text-[13px] font-semibold leading-none">Áp dụng</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Popover Pickers: DateRangeField, DateField, DateTimeField, ScheduleField   */
/* -------------------------------------------------------------------------- */

type DateRangeFieldProps = {
  label?: string;
  startName?: string;
  endName?: string;
  startValue?: string;
  endValue?: string;
  defaultStartValue?: string;
  defaultEndValue?: string;
  onChange?: (start: string, end: string) => void;
  disabled?: boolean;
  required?: boolean;
  allowOpenEnd?: boolean;
  minDate?: string;
  maxDate?: string;
  maxEndYearOfStart?: boolean;
  optionalLabel?: string;
  helperText?: string;
  className?: string;
  controlClassName?: string;
  singleDateMode?: boolean;
  compact?: boolean;
  hideLabel?: boolean;
  ariaLabel?: string;
  id?: string;
  invalid?: boolean;
  placeholder?: string;
  showPresets?: boolean;
};

export function DateRangeField({
  label = "",
  startName,
  endName,
  startValue,
  endValue,
  defaultStartValue = "",
  defaultEndValue = "",
  onChange,
  disabled = false,
  required = false,
  allowOpenEnd = true,
  minDate,
  maxDate,
  maxEndYearOfStart = false,
  optionalLabel = "Không bắt buộc",
  helperText,
  className = "",
  controlClassName = "",
  singleDateMode = false,
  compact = false,
  hideLabel = false,
  ariaLabel,
  id: explicitId,
  invalid = false,
  placeholder = "Chọn ngày",
  showPresets = true,
}: DateRangeFieldProps) {
  const controlled = startValue !== undefined || endValue !== undefined;
  const [internalStart, setInternalStart] = useState(defaultStartValue);
  const [internalEnd, setInternalEnd] = useState(defaultEndValue);
  const committedStart = controlled ? startValue ?? "" : internalStart;
  const committedEnd = controlled ? endValue ?? "" : internalEnd;
  const [draftStart, setDraftStart] = useState(committedStart);
  const [draftEnd, setDraftEnd] = useState(committedEnd);
  const [open, setOpen] = useState(false);
  const initial = parseDateKey(committedStart) ?? parseDateKey(vnTodayKey()) ?? new Date();
  const [month, setMonth] = useState(new Date(initial.getFullYear(), initial.getMonth(), 1, 12));
  const [focused, setFocused] = useState(committedStart || vnTodayKey());
  const triggerRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const id = useId();
  const labelId = useId();

  const popoverWidth = singleDateMode ? 328 : showPresets ? 752 : 600;
  const style = useFloatingPosition(open, triggerRef, popoverRef, popoverWidth, [
    month,
    draftStart,
    draftEnd,
  ]);

  function close(restoreFocus = false) {
    setOpen(false);
    if (restoreFocus) requestAnimationFrame(() => buttonRef.current?.focus());
  }
  useDismissPopover(open, triggerRef, popoverRef, close);

  function show() {
    const active = parseDateKey(committedStart) ?? parseDateKey(vnTodayKey()) ?? new Date();
    setDraftStart(committedStart);
    setDraftEnd(committedEnd);
    setMonth(new Date(active.getFullYear(), active.getMonth(), 1, 12));
    setFocused(committedStart || vnTodayKey());
    setOpen(true);
    requestAnimationFrame(() =>
      requestAnimationFrame(() =>
        popoverRef.current
          ?.querySelector<HTMLButtonElement>(`[data-date="${committedStart || vnTodayKey()}"]`)
          ?.focus()
      )
    );
  }

  function commit(start: string, end: string) {
    const normalizedEnd = start && !end && !allowOpenEnd ? start : end;
    if (!controlled) {
      setInternalStart(start);
      setInternalEnd(normalizedEnd);
    }
    onChange?.(start, normalizedEnd);
    close(true);
  }

  const summary = committedStart
    ? committedEnd && committedEnd !== committedStart
      ? `${formatVnDate(committedStart)} – ${formatVnDate(committedEnd)}`
      : formatVnDate(committedStart)
    : placeholder;

  const accessibleName = ariaLabel || label || placeholder;

  return (
    <div className={className}>
      {startName && <input type="hidden" name={startName} value={committedStart} />}
      {endName && <input type="hidden" name={endName} value={committedEnd} />}
      {!hideLabel && label && (
        <div className="mb-1.5 flex items-center justify-between gap-3">
          <span id={labelId} className="text-xs font-medium text-zinc-600">
            {label}
          </span>
          {!required && optionalLabel && (
            <span className="text-[11px] text-zinc-400">{optionalLabel}</span>
          )}
        </div>
      )}
      <div
        ref={triggerRef}
        className="relative"
        data-floating-layer
        data-open={open ? "true" : undefined}
      >
        <button
          ref={buttonRef}
          id={explicitId}
          type="button"
          disabled={disabled}
          onClick={() => (open ? close() : show())}
          style={invalid ? { borderColor: "var(--danger)" } : undefined}
          className={`tf-deadline-control flex w-full items-center text-left active:scale-[0.99] disabled:cursor-not-allowed disabled:bg-zinc-50 disabled:opacity-65 ${
            compact ? "min-h-9" : "min-h-10.5"
          } ${controlClassName}`}
          aria-labelledby={!hideLabel && label ? labelId : undefined}
          aria-label={hideLabel || !label ? accessibleName : undefined}
          aria-controls={open ? id : undefined}
          aria-haspopup="dialog"
          aria-expanded={open}
        >
          <CalendarDays
            size={compact ? 15 : 16}
            className={`${compact ? "ml-2.5" : "ml-3"} shrink-0 transition-colors ${
              committedStart ? "text-brand-700" : "text-zinc-400"
            }`}
            aria-hidden="true"
          />
          <span
            className={`min-w-0 flex-1 truncate ${compact ? "px-2 text-[13px]" : "px-2.5 text-sm"} font-medium tabular-nums ${
              committedStart ? "text-zinc-800" : "text-zinc-400"
            }`}
          >
            {summary}
          </span>
          <ChevronDown
            size={compact ? 14 : 15}
            className={`${compact ? "mr-2.5" : "mr-3"} shrink-0 text-zinc-400 transition-transform duration-150 ${
              open ? "rotate-180 text-zinc-600" : ""
            }`}
            aria-hidden="true"
          />
        </button>
      </div>
      {helperText && <p className="mt-1.5 text-xs text-zinc-500">{helperText}</p>}

      {open &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={popoverRef}
            id={id}
            role="dialog"
            aria-label={`Chọn ${accessibleName.toLowerCase()}`}
            data-floating-layer
            style={style}
            onKeyDown={(event) => trapPopoverFocus(event, popoverRef.current)}
            className="tf-scheduling-popover fixed z-[100] overflow-y-auto overscroll-contain"
          >
            {singleDateMode ? (
              <>
                <div className="p-4">
                  <CalendarGrid
                    month={month}
                    start={draftStart}
                    end=""
                    focused={focused}
                    min={minDate}
                    max={maxDate}
                    showInputRow
                    onMonthChange={setMonth}
                    onFocusChange={setFocused}
                    onSelect={(val) => commit(val, val)}
                  />
                </div>
                <div className="sticky bottom-0 z-10 flex items-center gap-2 border-t border-zinc-200/80 bg-white/95 px-4 py-2.5 backdrop-blur-xs">
                  {!required && (draftStart || committedStart) ? (
                    <button
                      type="button"
                      onClick={() => commit("", "")}
                      className="mr-auto rounded-lg px-2.5 py-1.5 text-zinc-500 transition-colors hover:bg-red-50 hover:text-red-600 focus-visible:outline-2 focus-visible:outline-brand-500"
                    >
                      <span className="text-xs font-medium">Xóa ngày</span>
                    </button>
                  ) : (
                    <span className="mr-auto" />
                  )}
                  <button
                    type="button"
                    onClick={() => close(true)}
                    className="inline-flex h-8 items-center justify-center rounded-lg border border-zinc-200/90 bg-white px-3 text-zinc-700 shadow-[0_1px_2px_rgb(16_24_40_/_0.05)] transition-colors hover:bg-zinc-50 focus-visible:outline-2 focus-visible:outline-brand-500"
                  >
                    <span className="text-xs font-semibold leading-none">Đóng</span>
                  </button>
                </div>
              </>
            ) : (
              <RangeCalendarCard
                startValue={draftStart}
                endValue={draftEnd}
                onChange={(nextStart, nextEnd) => {
                  setDraftStart(nextStart);
                  setDraftEnd(nextEnd);
                }}
                minDate={minDate}
                maxDate={maxDate}
                maxEndYearOfStart={maxEndYearOfStart}
                showPresets={showPresets}
                required={required}
                allowOpenEnd={allowOpenEnd}
                onClear={() => commit("", "")}
                onCancel={() => close(true)}
                onApply={(s, e) => commit(s, e)}
                className="rounded-none border-0 shadow-none"
              />
            )}
          </div>,
          document.body
        )}
    </div>
  );
}

export function DateField({
  label,
  name,
  id,
  value,
  defaultValue,
  onChange,
  minDate,
  maxDate,
  required = false,
  disabled = false,
  compact = false,
  hideLabel = false,
  ariaLabel,
  placeholder = "Chọn ngày",
  helperText,
  optionalLabel = "",
  className = "",
  controlClassName = "",
  invalid = false,
}: {
  label?: string;
  name?: string;
  id?: string;
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  minDate?: string;
  maxDate?: string;
  required?: boolean;
  disabled?: boolean;
  compact?: boolean;
  hideLabel?: boolean;
  ariaLabel?: string;
  placeholder?: string;
  helperText?: string;
  optionalLabel?: string;
  className?: string;
  controlClassName?: string;
  invalid?: boolean;
}) {
  return (
    <DateRangeField
      label={label}
      startName={name}
      id={id}
      startValue={value}
      endValue={value}
      defaultStartValue={defaultValue}
      defaultEndValue={defaultValue}
      onChange={onChange ? (start) => onChange(start) : undefined}
      minDate={minDate}
      maxDate={maxDate}
      required={required}
      disabled={disabled}
      compact={compact}
      hideLabel={hideLabel}
      ariaLabel={ariaLabel}
      placeholder={placeholder}
      allowOpenEnd
      optionalLabel={optionalLabel}
      helperText={helperText}
      className={className}
      controlClassName={controlClassName}
      invalid={invalid}
      singleDateMode
    />
  );
}

export function DateTimeField({
  label,
  name,
  id: explicitId,
  value,
  defaultValue = "",
  onChange,
  minDate,
  maxDate,
  required = false,
  disabled = false,
  compact = false,
  helperText,
  className = "",
  placeholder = "Chọn ngày và giờ",
}: {
  label?: string;
  name?: string;
  id?: string;
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  minDate?: string;
  maxDate?: string;
  required?: boolean;
  disabled?: boolean;
  compact?: boolean;
  helperText?: string;
  className?: string;
  placeholder?: string;
}) {
  const controlled = value !== undefined;
  const [internalValue, setInternalValue] = useState(defaultValue);
  const committed = controlled ? value ?? "" : internalValue;

  function parseParts(raw: string) {
    const [d = "", t = ""] = raw.split("T");
    const [h = "09", m = "00"] = t.split(":");
    return {
      date: parseDateKey(d) ? d : "",
      time: d
        ? `${pad(Math.min(23, Math.max(0, Number(h) || 0)))}:${pad(Math.min(59, Math.max(0, Number(m) || 0)))}`
        : "09:00",
    };
  }

  const parts = parseParts(committed);
  const [draftDate, setDraftDate] = useState(parts.date);
  const [draftTime, setDraftTime] = useState(parts.time);
  const [open, setOpen] = useState(false);
  const initial = parseDateKey(parts.date) ?? parseDateKey(vnTodayKey()) ?? new Date();
  const [month, setMonth] = useState(new Date(initial.getFullYear(), initial.getMonth(), 1, 12));
  const [focused, setFocused] = useState(parts.date || vnTodayKey());
  const triggerRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const id = useId();
  const labelId = useId();
  const style = useFloatingPosition(open, triggerRef, popoverRef, 328, [month]);

  function close(restoreFocus = false) {
    setOpen(false);
    if (restoreFocus) requestAnimationFrame(() => buttonRef.current?.focus());
  }
  useDismissPopover(open, triggerRef, popoverRef, close);

  function show() {
    const currentParts = parseParts(committed);
    const active = parseDateKey(currentParts.date) ?? parseDateKey(vnTodayKey()) ?? new Date();
    setDraftDate(currentParts.date || vnTodayKey());
    setDraftTime(currentParts.time || "09:00");
    setMonth(new Date(active.getFullYear(), active.getMonth(), 1, 12));
    setFocused(currentParts.date || vnTodayKey());
    setOpen(true);
    requestAnimationFrame(() =>
      requestAnimationFrame(() =>
        popoverRef.current
          ?.querySelector<HTMLButtonElement>(`[data-date="${currentParts.date || vnTodayKey()}"]`)
          ?.focus()
      )
    );
  }

  function stepTime(amount: -1 | 1) {
    const current = HALF_HOUR_SLOTS.indexOf(nearestHalfHourSlot(draftTime));
    const next = Math.min(HALF_HOUR_SLOTS.length - 1, Math.max(0, current + amount));
    setDraftTime(HALF_HOUR_SLOTS[next]);
  }

  function commit(nextDate: string, nextTime: string) {
    const nextValue = nextDate ? `${nextDate}T${nextTime}` : "";
    if (!controlled) setInternalValue(nextValue);
    onChange?.(nextValue);
    close(true);
  }

  return (
    <div className={className}>
      {name && <input type="hidden" name={name} value={committed} />}
      {label && (
        <div className="mb-1.5 flex items-center justify-between gap-3">
          <span id={labelId} className="text-xs font-medium text-zinc-600">
            {label}
          </span>
          {!required && <span className="text-[11px] text-zinc-400">Không bắt buộc</span>}
        </div>
      )}
      <div
        ref={triggerRef}
        className="relative"
        data-floating-layer
        data-open={open ? "true" : undefined}
      >
        <button
          ref={buttonRef}
          id={explicitId}
          type="button"
          disabled={disabled}
          onClick={() => (open ? close() : show())}
          className={`tf-deadline-control flex w-full items-center text-left active:scale-[0.99] disabled:cursor-not-allowed disabled:bg-zinc-50 disabled:opacity-65 ${
            compact ? "min-h-9" : "min-h-10.5"
          }`}
          aria-labelledby={label ? labelId : undefined}
          aria-controls={open ? id : undefined}
          aria-haspopup="dialog"
          aria-expanded={open}
        >
          <CalendarDays
            size={compact ? 15 : 16}
            className={`${compact ? "ml-2.5" : "ml-3"} shrink-0 transition-colors ${
              parts.date ? "text-brand-700" : "text-zinc-400"
            }`}
            aria-hidden="true"
          />
          <span className={`min-w-0 flex-1 ${compact ? "px-2" : "px-2.5 py-1"}`}>
            {parts.date ? (
              <span className="block truncate text-sm font-medium tabular-nums text-zinc-800">
                {formatVnDate(parts.date)}{" "}
                <span className="font-normal text-zinc-400">·</span>{" "}
                <span className="text-zinc-600">{parts.time}</span>
              </span>
            ) : (
              <span className="block truncate text-sm font-medium text-zinc-400">
                {placeholder}
              </span>
            )}
          </span>
          <ChevronDown
            size={15}
            className={`mr-3 shrink-0 text-zinc-400 transition-transform duration-150 ${
              open ? "rotate-180 text-zinc-600" : ""
            }`}
            aria-hidden="true"
          />
        </button>
      </div>
      {helperText && <p className="mt-1.5 text-xs text-zinc-500">{helperText}</p>}

      {open &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={popoverRef}
            id={id}
            role="dialog"
            aria-label={label ? `Chọn ${label.toLowerCase()}` : "Chọn ngày và giờ"}
            data-floating-layer
            style={style}
            onKeyDown={(event) => trapPopoverFocus(event, popoverRef.current)}
            className="tf-scheduling-popover fixed z-[100] overflow-y-auto overscroll-contain"
          >
            <div className="p-3.5">
              <CalendarGrid
                month={month}
                start={draftDate}
                end=""
                focused={focused}
                min={minDate}
                max={maxDate}
                showInputRow
                onMonthChange={setMonth}
                onFocusChange={setFocused}
                onSelect={(nextDate) => {
                  setDraftDate(nextDate);
                  setFocused(nextDate);
                }}
              />
            </div>
            <div className="border-t border-zinc-200/80 bg-zinc-50/75 px-3.5 py-2.5">
              <TimeStepper
                layout="inline"
                label="Giờ"
                value={draftTime}
                onStep={stepTime}
                onChange={setDraftTime}
              />
            </div>
            <div className="sticky bottom-0 z-10 flex items-center gap-2 border-t border-zinc-200/80 bg-white/95 px-3.5 py-2.5 backdrop-blur-xs">
              {!required && (draftDate || committed) && (
                <button
                  type="button"
                  onClick={() => commit("", "")}
                  className="mr-auto rounded-lg px-2 py-1.5 text-zinc-500 transition-colors hover:bg-red-50 hover:text-red-600 focus-visible:outline-2 focus-visible:outline-brand-500"
                >
                  <span className="text-xs font-medium">Xóa</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => close(true)}
                className="inline-flex h-9 flex-1 items-center justify-center rounded-lg border border-zinc-200/90 bg-white text-zinc-700 shadow-[0_1px_2px_rgb(16_24_40_/_0.05)] transition-colors hover:bg-zinc-50 focus-visible:outline-2 focus-visible:outline-brand-500"
              >
                <span className="text-[13px] font-semibold leading-none">Hủy</span>
              </button>
              <button
                type="button"
                disabled={required && !draftDate}
                onClick={() => commit(draftDate, draftTime)}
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

export function ScheduleField({
  label,
  date,
  startTime,
  endTime,
  onChange,
  dateName = "date",
  startName = "startTime",
  endName = "endTime",
  disablePast = false,
}: {
  label: string;
  date: string;
  startTime: string;
  endTime: string;
  onChange: (date: string, startTime: string, endTime: string) => void;
  dateName?: string;
  startName?: string;
  endName?: string;
  disablePast?: boolean;
}) {
  const [draftDate, setDraftDate] = useState(date);
  const [draftStart, setDraftStart] = useState(startTime);
  const [draftEnd, setDraftEnd] = useState(endTime);
  const [feedback, setFeedback] = useState("");
  const [validationNow, setValidationNow] = useState(0);
  const [open, setOpen] = useState(false);
  const active = parseDateKey(date) ?? parseDateKey(vnTodayKey()) ?? new Date();
  const [month, setMonth] = useState(new Date(active.getFullYear(), active.getMonth(), 1, 12));
  const [focused, setFocused] = useState(date || vnTodayKey());
  const triggerRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const id = useId();
  const labelId = useId();
  const style = useFloatingPosition(open, triggerRef, popoverRef, 336, [month, feedback]);

  function close(restoreFocus = false) {
    setOpen(false);
    setFeedback("");
    if (restoreFocus) requestAnimationFrame(() => buttonRef.current?.focus());
  }
  useDismissPopover(open, triggerRef, popoverRef, close);

  function show() {
    const current = parseDateKey(date) ?? parseDateKey(vnTodayKey()) ?? new Date();
    setDraftDate(date || vnTodayKey());
    setDraftStart(startTime);
    setDraftEnd(endTime);
    setMonth(new Date(current.getFullYear(), current.getMonth(), 1, 12));
    setFocused(date || vnTodayKey());
    setFeedback("");
    setValidationNow(Date.now());
    setOpen(true);
    requestAnimationFrame(() =>
      requestAnimationFrame(() =>
        popoverRef.current
          ?.querySelector<HTMLButtonElement>(`[data-date="${date || vnTodayKey()}"]`)
          ?.focus()
      )
    );
  }

  function step(which: "start" | "end", amount: -1 | 1) {
    const normalizedStart = nearestHalfHourSlot(draftStart);
    const normalizedEnd = nearestHalfHourSlot(draftEnd);
    const startIndex = HALF_HOUR_SLOTS.indexOf(normalizedStart);
    const endIndex = Math.max(startIndex + 1, HALF_HOUR_SLOTS.indexOf(normalizedEnd));
    if (which === "start") {
      const duration = Math.max(1, endIndex - startIndex);
      const nextStart = Math.min(HALF_HOUR_SLOTS.length - 2, Math.max(0, startIndex + amount));
      const nextEnd = Math.min(HALF_HOUR_SLOTS.length - 1, nextStart + duration);
      setDraftStart(HALF_HOUR_SLOTS[nextStart]);
      setDraftEnd(HALF_HOUR_SLOTS[nextEnd]);
      setFeedback(`Giữ thời lượng ${formatDurationSlots(duration)}.`);
    } else {
      const nextEnd = Math.min(HALF_HOUR_SLOTS.length - 1, Math.max(startIndex + 1, endIndex + amount));
      if (nextEnd === endIndex && amount < 0) {
        setFeedback("Giờ kết thúc phải sau giờ bắt đầu.");
        return;
      }
      setDraftEnd(HALF_HOUR_SLOTS[nextEnd]);
      setFeedback("");
    }
  }

  function changeTime(which: "start" | "end", value: string) {
    if (which === "end") {
      if (value <= draftStart) {
        setFeedback("Giờ kết thúc phải sau giờ bắt đầu.");
        return;
      }
      setDraftEnd(value);
      setFeedback("");
      return;
    }
    const oldStart = HALF_HOUR_SLOTS.indexOf(nearestHalfHourSlot(draftStart));
    const oldEnd = Math.max(oldStart + 1, HALF_HOUR_SLOTS.indexOf(nearestHalfHourSlot(draftEnd)));
    const duration = Math.max(1, oldEnd - oldStart);
    const nextStart = HALF_HOUR_SLOTS.indexOf(value);
    const nextEnd = Math.min(HALF_HOUR_SLOTS.length - 1, nextStart + duration);
    setDraftStart(value);
    setDraftEnd(HALF_HOUR_SLOTS[nextEnd]);
    setFeedback(`Giờ kết thúc tự đổi để giữ thời lượng ${formatDurationSlots(duration)}.`);
  }

  const past = disablePast && Boolean(
    draftDate &&
      draftStart &&
      validationNow &&
      new Date(`${draftDate}T${draftStart}:00+07:00`).getTime() < validationNow
  );
  const invalidRange = !draftDate || !draftStart || !draftEnd || draftEnd <= draftStart;

  const durationSlots = useMemo(() => {
    const s = HALF_HOUR_SLOTS.indexOf(nearestHalfHourSlot(draftStart));
    const e = HALF_HOUR_SLOTS.indexOf(nearestHalfHourSlot(draftEnd));
    return e > s ? e - s : 0;
  }, [draftStart, draftEnd]);

  return (
    <div>
      <input type="hidden" name={dateName} value={date} />
      <input type="hidden" name={startName} value={startTime} />
      <input type="hidden" name={endName} value={endTime} />
      <span id={labelId} className="tf-label">{label}</span>
      <div ref={triggerRef} data-floating-layer data-open={open ? "true" : undefined}>
        <button
          ref={buttonRef}
          type="button"
          onClick={() => (open ? close() : show())}
          className="tf-deadline-control flex min-h-11 w-full items-center text-left active:scale-[0.99]"
          aria-labelledby={labelId}
          aria-controls={open ? id : undefined}
          aria-haspopup="dialog"
          aria-expanded={open}
        >
          <CalendarDays size={16} className="ml-3 shrink-0 text-brand-700" aria-hidden="true" />
          <span className="min-w-0 flex-1 px-2.5 py-1">
            <span className="block truncate text-sm font-medium tabular-nums text-zinc-800">
              {formatVnDate(date)}
            </span>
            <span className="block truncate text-[11px] font-medium tabular-nums text-zinc-500">
              {startTime} – {endTime}
            </span>
          </span>
          <ChevronDown
            size={15}
            className={`mr-3 shrink-0 text-zinc-400 transition-transform duration-150 ${
              open ? "rotate-180 text-zinc-600" : ""
            }`}
            aria-hidden="true"
          />
        </button>
      </div>

      {open &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={popoverRef}
            id={id}
            role="dialog"
            aria-label={`Chọn ${label.toLowerCase()}`}
            data-floating-layer
            style={style}
            onKeyDown={(event) => trapPopoverFocus(event, popoverRef.current)}
            className="tf-scheduling-popover fixed z-[100] overflow-y-auto overscroll-contain"
          >
            <div className="p-3.5">
              <CalendarGrid
                month={month}
                start={draftDate}
                end=""
                focused={focused}
                min={disablePast ? vnTodayKey() : undefined}
                showInputRow
                onMonthChange={setMonth}
                onFocusChange={setFocused}
                onSelect={(value) => {
                  setDraftDate(value);
                  setFocused(value);
                  setFeedback("");
                }}
              />
            </div>
            <div className="border-t border-zinc-200/80 bg-zinc-50/75 px-3.5 py-2.5">
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.04em] text-zinc-400">
                  <Clock size={12} aria-hidden="true" />
                  Khung giờ
                </span>
                {durationSlots > 0 && (
                  <span className="rounded-full bg-brand-100/80 px-2 py-0.5 text-[10.5px] font-semibold tabular-nums text-brand-800">
                    {formatDurationSlots(durationSlots)}
                  </span>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <TimeStepper
                  label="Bắt đầu"
                  value={draftStart}
                  onStep={(amount) => step("start", amount)}
                  onChange={(value) => changeTime("start", value)}
                />
                <TimeStepper
                  label="Kết thúc"
                  value={draftEnd}
                  minExclusive={draftStart}
                  onStep={(amount) => step("end", amount)}
                  onChange={(value) => changeTime("end", value)}
                />
              </div>
              {(feedback || past) && (
                <p
                  className={`mt-2 text-[10.5px] leading-4 ${past ? "font-medium text-red-600" : "text-zinc-500"}`}
                  aria-live="polite"
                >
                  {past ? "Không thể đặt lịch họp trong quá khứ." : feedback}
                </p>
              )}
            </div>
            <div className="sticky bottom-0 z-10 grid grid-cols-2 gap-2 border-t border-zinc-200/80 bg-white/95 px-3.5 py-2.5 backdrop-blur-xs">
              <button
                type="button"
                onClick={() => close(true)}
                className="inline-flex h-9 items-center justify-center rounded-lg border border-zinc-200/90 bg-white text-zinc-700 shadow-[0_1px_2px_rgb(16_24_40_/_0.05)] transition-colors hover:bg-zinc-50 focus-visible:outline-2 focus-visible:outline-brand-500"
              >
                <span className="text-[13px] font-semibold leading-none">Hủy</span>
              </button>
              <button
                type="button"
                disabled={invalidRange || past}
                onClick={() => {
                  onChange(draftDate, draftStart, draftEnd);
                  close(true);
                }}
                className="inline-flex h-9 items-center justify-center rounded-lg bg-brand-400 text-zinc-950 shadow-[0_1px_2px_rgba(115,148,25,0.24)] transition-[background-color,transform] hover:bg-brand-500 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500"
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
