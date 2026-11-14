export default function Loading() {
  return (
    <main className="page-bg min-h-screen px-6 py-8">
      <section className="mx-auto grid max-w-7xl gap-6">
        {/* Header skeleton */}
        <div className="h-36 animate-pulse rounded-lg bg-white/60" />
        {/* Widget row skeleton */}
        <div className="grid gap-6 sm:grid-cols-3">
          {[...Array(3)].map((_, i) => (
            <div key={i} className="h-28 animate-pulse rounded-lg bg-white/80" />
          ))}
        </div>
        {/* 3-col cards skeleton */}
        <div className="grid gap-6 sm:grid-cols-3">
          {[...Array(6)].map((_, i) => (
            <div key={i} className="h-44 animate-pulse rounded-lg bg-white/80" />
          ))}
        </div>
      </section>
    </main>
  );
}
