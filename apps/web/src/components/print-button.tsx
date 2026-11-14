'use client';

export function PrintButton() {
  return (
    <button
      onClick={() => window.print()}
      className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950"
    >
      Print
    </button>
  );
}
