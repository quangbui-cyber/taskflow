"use client";

import { useState, useTransition } from "react";
import { Pin, PinOff } from "lucide-react";
import { toggleProjectPin } from "@/app/actions/pins";

export default function ProjectPinButton({ projectId, pinned: initialPinned }: { projectId: string; pinned: boolean }) {
  const [pinned, setPinned] = useState(initialPinned);
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  const label = pinned ? "Bỏ ghim khỏi thanh bên" : "Ghim lên thanh bên";

  return (
    <span className="relative inline-flex shrink-0">
      <button
        type="button"
        disabled={pending}
        aria-pressed={pinned}
        aria-label={label}
        title={label}
        onClick={() =>
          startTransition(async () => {
            setError("");
            const result = await toggleProjectPin(projectId);
            if (result.error) setError(result.error);
            else if (result.pinned !== undefined) setPinned(result.pinned);
          })
        }
        className={`flex h-8 w-8 items-center justify-center rounded-[8px] transition-colors disabled:opacity-50 ${
          pinned ? "bg-brand-50 text-brand-700 hover:bg-brand-100" : "text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700"
        }`}
      >
        {pinned ? <PinOff size={16} aria-hidden="true" /> : <Pin size={16} aria-hidden="true" />}
      </button>
      {error && (
        <span role="alert" className="absolute left-0 top-full z-20 mt-1 w-64 rounded-[8px] bg-zinc-900 px-3 py-2 text-xs text-white shadow-lg">
          {error}
        </span>
      )}
    </span>
  );
}
