import { getServerApiUrl } from '@/lib/api';
import { InviteAcceptForm } from './invite-accept-form';

interface InviteInfo {
  login: string;
  displayName: string;
}

const API_URL = getServerApiUrl();

export default async function InternalInviteAcceptPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;

  let info: InviteInfo | null = null;
  let expired = false;

  try {
    const res = await fetch(`${API_URL}/admin/staff/invite/${token}`, {
      cache: 'no-store',
    });
    if (res.ok) {
      info = await res.json() as InviteInfo;
    } else {
      expired = true;
    }
  } catch {
    expired = true;
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4">
      <div className="w-full max-w-sm space-y-6 rounded-lg border border-slate-200 bg-white p-8 shadow-lg">
        <div className="space-y-1">
          <p className="font-mono text-xs uppercase tracking-[0.2em] text-slate-400">
            Toplegen Internal Portal
          </p>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-950">
            {expired ? 'Link expired' : 'Set your password'}
          </h1>
        </div>

        {expired || !info ? (
          <div className="space-y-3">
            <p className="text-sm text-slate-500">
              This invite link is invalid or has expired. Please contact your administrator to
              send a new invite.
            </p>
            <a
              href="/internal/login"
              className="block rounded-lg bg-slate-950 px-4 py-3 text-center text-sm font-medium text-white transition hover:bg-slate-800"
            >
              Go to login
            </a>
          </div>
        ) : (
          <>
            <div className="rounded-lg bg-slate-50 px-4 py-3 text-sm text-slate-600">
              <p>
                <span className="font-medium">Name:</span> {info.displayName}
              </p>
              <p>
                <span className="font-medium">Login:</span> {info.login}
              </p>
            </div>
            <InviteAcceptForm token={token} />
          </>
        )}
      </div>
    </div>
  );
}
