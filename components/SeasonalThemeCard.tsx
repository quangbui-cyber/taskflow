"use client";

import { useFormStatus } from "react-dom";
import { setSeasonalTheme } from "@/app/actions/season";

function SeasonalThemeSwitch({ enabled }: { enabled: boolean }) {
  const { pending } = useFormStatus();

  return (
    <button
      type="submit"
      role="switch"
      aria-checked={enabled}
      aria-labelledby="seasonal-theme-label"
      disabled={pending}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors duration-150 motion-reduce:transition-none disabled:opacity-60 ${
        enabled ? "bg-brand-500" : "bg-zinc-300"
      }`}
    >
      <span
        aria-hidden="true"
        className={`inline-block h-5 w-5 rounded-full bg-white shadow-sm transition-transform duration-150 motion-reduce:transition-none ${
          enabled ? "translate-x-[22px]" : "translate-x-0.5"
        }`}
      />
    </button>
  );
}

export default function SeasonalThemeCard({ enabled }: { enabled: boolean }) {
  return (
    <section className="tf-panel overflow-hidden">
      <form
        action={setSeasonalTheme.bind(null, !enabled)}
        className="flex items-center justify-between gap-4 px-5 py-4"
      >
        <div>
          <h2 id="seasonal-theme-label" className="font-semibold">
            Trang trí Giáng sinh
          </h2>
          <p className="mt-0.5 text-sm text-zinc-500">
            Hiển thị trang trí và lời chúc Giáng sinh trên giao diện.
          </p>
        </div>
        <SeasonalThemeSwitch enabled={enabled} />
      </form>
    </section>
  );
}
