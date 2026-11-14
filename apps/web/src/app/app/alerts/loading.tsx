export default function Loading() {
  return (
    <main className="page-bg min-h-screen px-6 py-8">
      <section className="mx-auto grid max-w-7xl gap-6">
        {/* Header skeleton */}
        <div className="h-36 animate-pulse rounded-lg bg-white/60" />
        {/* Alert cards skeleton — taller rows */}
        <div className="grid gap-4">
          {[...Array(3)].map((_, i) => (
            <div key={i} className="h-32 animate-pulse rounded-lg bg-white/80" />
          ))}
        </div>
      </section>
    </main>
  );
}
