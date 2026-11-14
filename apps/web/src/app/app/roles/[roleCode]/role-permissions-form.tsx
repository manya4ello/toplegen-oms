'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

interface RolePermissionsFormProps {
  roleCode: string;
  availablePermissions: string[];
  selectedPermissions: string[];
}

export function RolePermissionsForm({
  roleCode,
  availablePermissions,
  selectedPermissions,
}: RolePermissionsFormProps) {
  const router = useRouter();
  const [permissions, setPermissions] = useState<string[]>(selectedPermissions);
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);
  const [saved, setSaved] = useState(false);

  function togglePermission(permission: string) {
    setPermissions((current) =>
      current.includes(permission)
        ? current.filter((item) => item !== permission)
        : [...current, permission],
    );
  }

  async function handleSave() {
    setIsPending(true);
    setError(null);

    const response = await fetch(`/api/roles/${roleCode}/permissions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ permissions }),
    });

    const body = (await response.json().catch(() => null)) as
      | { ok?: boolean; message?: string }
      | null;

    if (!response.ok || !body?.ok) {
      setError(body?.message ?? 'Unable to update role permissions');
      setIsPending(false);
      return;
    }

    router.refresh();
    setSaved(true);
    setTimeout(() => setSaved(false), 3000);
    setIsPending(false);
  }

  return (
    <div className="grid gap-4">
      <div className="grid gap-3 md:grid-cols-2">
        {availablePermissions.map((permission) => {
          const isChecked = permissions.includes(permission);

          return (
            <label key={permission} className={`flex items-center justify-between rounded-lg border px-4 py-3 text-sm transition ${isChecked ? 'border-slate-950 bg-slate-950 text-white' : 'border-slate-200 bg-slate-50 text-slate-700'}`}>
              <span>{permission}</span>
              <input
                type="checkbox"
                checked={isChecked}
                onChange={() => togglePermission(permission)}
                className="h-4 w-4 accent-slate-950"
              />
            </label>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={handleSave}
          disabled={isPending}
          className="rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isPending ? 'Saving...' : 'Save permissions'}
        </button>
        <p className="text-sm text-slate-600">Changes recalculate effective access for all users holding this role.</p>
      </div>
      {saved ? <p className="text-sm text-emerald-600">Permissions saved.</p> : null}
      {error ? <p className="text-sm text-red-600">{error}</p> : null}
    </div>
  );
}