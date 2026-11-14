'use client';

import { useState } from 'react';
import { DsarCreateForm } from './dsar-create-form';

export function DsarCreateToggle() {
  const [open, setOpen] = useState(false);

  if (open) {
    return (
      <div className="w-full">
        <DsarCreateForm onClose={() => setOpen(false)} />
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => setOpen(true)}
      className="rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800"
    >
      New Request
    </button>
  );
}
