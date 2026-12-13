export default function CostFlowLoading() {
  return (
    <div className="flex min-h-screen bg-zinc-50" role="status" aria-live="polite" aria-busy="true" aria-label="Đang tải tài chính dự án">
      <span className="sr-only">Đang tải CostFlow…</span>
      {/* Sidebar placeholder on desktop */}
      <aside className="hidden w-64 shrink-0 border-r border-zinc-200 bg-white lg:block">
        <div className="space-y-4 p-4">
          <div className="h-6 w-32 animate-pulse rounded bg-zinc-200" />
          <div className="space-y-2 pt-2">
            {Array.from({ length: 6 }).map((_, idx) => (
              <div key={idx} className="h-8 w-full animate-pulse rounded bg-zinc-100" />
            ))}
          </div>
        </div>
      </aside>

      <div className="min-w-0 flex-1">
        {/* Project header & tab nav skeleton */}
        <header className="border-b border-zinc-200 bg-white px-4 pt-3 sm:px-6">
          <div className="flex items-center gap-3">
            <span className="h-3 w-3 shrink-0 animate-pulse rounded-full bg-zinc-200" />
            <div className="h-6 w-56 animate-pulse rounded bg-zinc-200" />
          </div>
          <div className="mt-3 flex gap-4 pb-2.5">
            {Array.from({ length: 5 }).map((_, idx) => (
              <div key={idx} className="h-4 w-20 animate-pulse rounded bg-zinc-100" />
            ))}
          </div>
        </header>

        {/* CostFlow workspace skeleton */}
        <div className="mx-auto max-w-[1180px] space-y-6 px-4 py-6 sm:px-6">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="h-7 w-44 animate-pulse rounded bg-zinc-200" />
              <div className="h-5 w-24 animate-pulse rounded-full bg-zinc-100" />
            </div>
            <div className="h-9 w-36 animate-pulse rounded-lg bg-zinc-200" />
          </div>

          <div className="flex gap-6 border-b border-zinc-200 pb-3">
            {["w-20", "w-32", "w-28", "w-24"].map((width, idx) => (
              <div key={idx} className={`h-4 ${width} animate-pulse rounded bg-zinc-200`} />
            ))}
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {Array.from({ length: 4 }).map((_, idx) => (
              <div key={idx} className="space-y-3 rounded-xl border border-zinc-200 bg-white p-4">
                <div className="h-3.5 w-24 animate-pulse rounded bg-zinc-100" />
                <div className="h-6 w-32 animate-pulse rounded bg-zinc-200" />
                <div className="h-3 w-20 animate-pulse rounded bg-zinc-100" />
              </div>
            ))}
          </div>

          <div className="space-y-3 rounded-xl border border-zinc-200 bg-white p-5">
            <div className="h-5 w-48 animate-pulse rounded bg-zinc-200" />
            {Array.from({ length: 4 }).map((_, idx) => (
              <div key={idx} className="h-11 w-full animate-pulse rounded bg-zinc-100" />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
