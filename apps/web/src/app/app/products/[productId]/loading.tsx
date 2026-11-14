export default function Loading() {
  return (
    <div className="mx-auto max-w-5xl px-4 py-8 animate-pulse">
      <div className="mb-6 h-6 w-48 rounded-full bg-slate-200" />
      <div className="mb-8 grid gap-2">
        <div className="h-8 w-72 rounded-full bg-slate-200" />
        <div className="h-4 w-56 rounded-full bg-slate-200" />
      </div>
      <div className="grid gap-4">
        <div className="h-32 rounded-lg bg-slate-100" />
        <div className="h-48 rounded-lg bg-slate-100" />
        <div className="h-24 rounded-lg bg-slate-100" />
      </div>
    </div>
  );
}
