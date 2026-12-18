// Shown while the agents page streams in.
const bar = "animate-pulse rounded-lg bg-surface-3 motion-reduce:animate-none";

export default function Loading() {
  return (
    <div role="status" aria-live="polite" className="pb-12">
      <span className="sr-only">Loading agents…</span>
      <div className="pb-6 pt-8">
        <div className={`${bar} mb-3 h-3 w-20`} />
        <div className={`${bar} h-10 w-56 max-w-full`} />
        <div className={`${bar} mt-3 h-4 w-96 max-w-full`} />
      </div>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="h-[28rem] rounded-[var(--radius-card)] border border-border bg-surface p-5">
          <div className={`${bar} h-5 w-48`} />
          <div className="mt-5 space-y-3">
            {Array.from({ length: 4 }, (_, i) => (
              <div key={i} className={`${bar} h-12 w-full`} />
            ))}
          </div>
        </div>
        <div className="space-y-6">
          {Array.from({ length: 2 }, (_, i) => (
            <div
              key={i}
              className="h-48 rounded-[var(--radius-card)] border border-border bg-surface p-5"
            >
              <div className={`${bar} h-5 w-36`} />
              <div className={`${bar} mt-5 h-16 w-full`} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
