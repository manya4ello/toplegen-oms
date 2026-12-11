import { apiFetch } from '@/lib/api';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { createHash } from 'node:crypto';
import { RfqNewForm } from './rfq-new-form';
import { getPortalSessionToken } from "@/lib/session";

export default async function PortalRfqNewPage() {
  const token = await getPortalSessionToken();

  if (!token) {
    redirect('/portal/login');
  }
  const draftScope = createHash('sha256').update(token).digest('hex').slice(0, 24);

  const directory = await apiFetch<{ units: string[] }>('/portal/rfq-units', {
    headers: { Authorization: `Bearer ${token}` },
  }).catch(() => null);

  return (
    <div className="mx-auto max-w-2xl space-y-4 p-4">
      <div className="flex items-center gap-2">
        <Link href="/portal/rfqs" className="text-sm text-blue-600 hover:underline">
          ← Requests
        </Link>
      </div>
      <h1 className="text-2xl font-semibold tracking-tight text-slate-950">
        New request
      </h1>
      <div className="rounded-lg border border-slate-200 bg-white p-5">
        <RfqNewForm draftScope={draftScope} units={directory?.units ?? null} />
      </div>
    </div>
  );
}
