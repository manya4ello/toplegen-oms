/**
 * Skeleton for the quotation document (FEAT-138). It mirrors the real layout —
 * sticky header, chain/stepper/tabs, then the line grid and totals beside the
 * properties rail — so the page does not rearrange itself when data lands.
 */
export default function Loading() {
  return (
    <main
      className="min-h-screen px-6 py-6"
      style={{ background: "var(--bg-canvas)" }}
      aria-busy="true"
    >
      <section className="mx-auto flex max-w-[1400px] flex-col gap-5">
        <div
          className="h-20 animate-pulse rounded-card motion-reduce:animate-none"
          style={{ background: "var(--bg-surface)" }}
        />
        <div
          className="h-9 animate-pulse rounded-input motion-reduce:animate-none"
          style={{ background: "var(--bg-surface-2)" }}
        />
        <div className="grid gap-5 lg:grid-cols-[1fr_320px]">
          <div className="flex min-w-0 flex-col gap-5">
            <div
              className="h-80 animate-pulse rounded-card motion-reduce:animate-none"
              style={{ background: "var(--bg-surface)" }}
            />
            <div
              className="h-40 animate-pulse rounded-card motion-reduce:animate-none"
              style={{ background: "var(--bg-surface)" }}
            />
          </div>
          <div className="hidden flex-col gap-3 lg:flex">
            <div
              className="h-48 animate-pulse rounded-card motion-reduce:animate-none"
              style={{ background: "var(--bg-surface)" }}
            />
            <div
              className="h-32 animate-pulse rounded-card motion-reduce:animate-none"
              style={{ background: "var(--bg-surface)" }}
            />
          </div>
        </div>
      </section>
    </main>
  );
}
