"use client";

import { useState } from "react";
import {
  CalendarCheck,
  CalendarClock,
  CalendarX2,
  ChevronDown,
  FileText,
  Mic,
  type LucideIcon,
} from "lucide-react";
import { MeetingResponseButtons } from "@/components/MeetingActions";
import type { MeetingInboxEntry } from "@/lib/notificationInbox";

const MEETING_ICON: Record<string, LucideIcon> = {
  MEETING_CANCELLED: CalendarX2,
  MEETING_RESPONSE: CalendarCheck,
  MEETING_RECAP_READY: FileText,
  MEETING_RECAP_FAILED: FileText,
  MEETING_RECAP_SHARED: FileText,
  MEETING_RECAP_PROMPT: Mic,
};

export default function MeetingInboxBlock({
  entries,
  summary,
  readingId,
  onOpen,
}: {
  entries: MeetingInboxEntry[];
  summary: string;
  readingId: string | null;
  onOpen: (entry: MeetingInboxEntry) => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <section className="border-b border-zinc-200 last:border-b-0">
      <h2>
        <button
          type="button"
          aria-expanded={open}
          aria-controls="meeting-inbox"
          onClick={() => setOpen((current) => !current)}
          className="flex min-h-12 w-full items-center gap-3 px-4 py-3 text-left text-sm transition-colors hover:bg-zinc-50 sm:px-5"
        >
          <span className="shrink-0 font-semibold text-zinc-900">Lịch họp</span>
          <span className="min-w-0 flex-1 font-normal text-zinc-500">{summary}</span>
          <ChevronDown
            size={16}
            aria-hidden="true"
            className={`shrink-0 text-zinc-500 transition-transform motion-reduce:transition-none ${
              open ? "rotate-180" : ""
            }`}
          />
        </button>
      </h2>

      <ul id="meeting-inbox" hidden={!open} className="divide-y divide-zinc-100 border-t border-zinc-100">
        {entries.map((entry) => {
          const Icon = MEETING_ICON[entry.type] ?? CalendarClock;
          const detailsId = `meeting-inbox-${entry.id}`;
          const hasDetails = Boolean(entry.details || entry.replies);

          return (
            <li key={entry.id} className={entry.read ? "bg-white" : "bg-brand-50/65"}>
              <button
                type="button"
                onClick={() => onOpen(entry)}
                disabled={readingId === entry.id}
                className={`flex w-full gap-3 px-4 py-3.5 text-left transition-colors sm:px-5 ${
                  entry.read ? "hover:bg-zinc-50" : "hover:bg-brand-50"
                } disabled:cursor-wait disabled:opacity-70`}
                aria-label={`${entry.read ? "Đã đọc" : "Chưa đọc"}: ${entry.message}`}
                aria-describedby={hasDetails ? detailsId : undefined}
              >
                <span
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-[8px] ${
                    entry.read ? "bg-zinc-100 text-zinc-500" : "bg-brand-100 text-brand-700"
                  }`}
                >
                  <Icon size={18} strokeWidth={1.8} aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1">
                  <span
                    className={`block break-words text-sm leading-5 ${
                      entry.read ? "font-normal text-zinc-600" : "font-semibold text-zinc-900"
                    }`}
                  >
                    {entry.message}
                  </span>
                  {hasDetails && (
                    <span id={detailsId} className="mt-1 block space-y-0.5 text-xs text-zinc-500">
                      {entry.details && <span className="block">{entry.details}</span>}
                      {entry.replies && <span className="block">{entry.replies}</span>}
                    </span>
                  )}
                </span>
                <span className="flex h-8 w-8 shrink-0 items-center justify-center">
                  {!entry.read && (
                    <span
                      className="h-2.5 w-2.5 rounded-full bg-brand-400 ring-4 ring-brand-100"
                      title="Chưa đọc"
                      aria-hidden="true"
                    />
                  )}
                </span>
              </button>
              {entry.awaitingReply && entry.meetingId && (
                <div className="pb-3.5 pl-[68px] pr-4 sm:pl-[72px] sm:pr-5">
                  <MeetingResponseButtons meetingId={entry.meetingId} response="PENDING" />
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
