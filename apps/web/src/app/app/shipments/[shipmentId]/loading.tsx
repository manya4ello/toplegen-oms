export default function Loading() {
  return (
    <main className="page-bg min-h-screen px-6 py-8">
      <section className="mx-auto grid max-w-7xl gap-6">
        <div className="h-36 animate-pulse rounded-lg bg-white/60" />
        <div className="grid gap-6 lg:grid-cols-[1.15fr_0.85fr]">
          <div className="h-96 animate-pulse rounded-lg bg-white/80" />
          <div className="grid gap-6">
            <div className="h-44 animate-pulse rounded-lg bg-white/80" />
            <div className="h-44 animate-pulse rounded-lg bg-white/80" />
          </div>
        </div>
      </section>
    </main>
  );
}
