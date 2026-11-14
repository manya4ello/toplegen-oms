import { notFound } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import { InviteAcceptForm } from './invite-accept-form';

interface InviteInfo {
  email: string;
  name: string;
  companyName: string;
}

export default async function InviteAcceptPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;

  let info: InviteInfo;
  try {
    info = await apiFetch<InviteInfo>(`/portal/auth/invite/${token}`);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4 dark:bg-slate-950">
      <div className="w-full max-w-sm space-y-6 rounded-lg border border-slate-200 bg-white p-8 shadow-lg dark:border-slate-800 dark:bg-slate-900">
        <div className="space-y-1">
          <p className="font-mono text-xs uppercase tracking-[0.2em] text-slate-400">Customer Portal</p>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-950 dark:text-slate-100">
            Set up your account
          </h1>
          <p className="text-sm text-slate-500">
            You&apos;ve been invited by <span className="font-medium text-slate-700 dark:text-slate-300">{info.companyName}</span>
          </p>
        </div>

        <div className="rounded-lg bg-slate-50 px-4 py-3 text-sm text-slate-600 dark:bg-slate-800 dark:text-slate-400">
          <p><span className="font-medium">Name:</span> {info.name}</p>
          <p><span className="font-medium">Email:</span> {info.email}</p>
        </div>

        <InviteAcceptForm token={token} />
      </div>
    </div>
  );
}
