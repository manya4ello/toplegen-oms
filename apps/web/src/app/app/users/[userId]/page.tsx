import Link from 'next/link';
import { redirect } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import type { UserWorkspace } from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { StatusBadge } from '@/components/status-badge';
import { ROLE_LABEL, humanize } from '@/lib/labels';

interface PageProps {
  params: Promise<{ userId: string }>;
}

export default async function UserDetailPage({ params }: PageProps) {
  const token = await getSessionToken();

  if (!token) {
    redirect('/login');
  }

  const { userId } = await params;
  let workspace: UserWorkspace;

  try {
    workspace = await apiFetch<UserWorkspace>(`/users/${userId}/workspace`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    redirect('/app/users');
  }

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-6xl gap-6">
        <header className="flex flex-col gap-4 rounded-lg border border-white/70 bg-white/85 p-6 shadow-[0_18px_60px_rgba(15,23,42,0.08)] md:flex-row md:items-center md:justify-between">
          <div>
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">User workspace</p>
            <h1 className="mt-2 text-4xl font-semibold tracking-[-0.04em] text-balance">{workspace.user.displayName}</h1>
            <p className="mt-3 max-w-2xl text-sm leading-6 text-slate-600">{workspace.user.login} | {workspace.user.email ?? 'No email configured'}</p>
          </div>
          <div className="flex flex-wrap gap-3">
            <Link href="/app/audit" className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950">Open audit feed</Link>
            <Link href="/app/roles" className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950">Open roles</Link>
            <Link href="/app/users" className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950">User list</Link>
          </div>
        </header>

        <section className="grid gap-6 lg:grid-cols-[0.9fr_1.1fr]">
          <article className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">Identity</p>
            <div className="mt-5 grid gap-3 text-sm leading-6 text-slate-700">
              <p>Login: {workspace.user.login}</p>
              <StatusBadge value={workspace.user.isActive ? 'active' : 'inactive'} />
              <p>Last login: {workspace.user.lastLoginAt ? new Date(workspace.user.lastLoginAt).toLocaleString('en-GB') : 'Never'}</p>
            </div>
            <div className="mt-6">
              <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">Roles</p>
              <div className="mt-3 flex flex-wrap gap-2">
                {workspace.user.roles.map((role) => <Link key={role} href={`/app/roles/${role}`} className="rounded-full bg-slate-950 px-3 py-1.5 text-sm text-white transition hover:bg-slate-800">{ROLE_LABEL[role] ?? role}</Link>)}
              </div>
            </div>
            <div className="mt-6">
              <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">Permissions</p>
              <div className="mt-3 flex flex-wrap gap-2">
                {workspace.user.permissions.map((permission) => (
                  <span key={permission} className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1.5 text-sm text-slate-700" title={permission}>
                    {permission.split('.').map(humanize).join(': ')}
                  </span>
                ))}
              </div>
            </div>
          </article>

          <article className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">Audit trail</p>
            <div className="mt-4 grid gap-3 text-sm text-slate-700">
              {workspace.auditTrail.length > 0 ? workspace.auditTrail.map((event) => (
                <div key={event.id} className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3">
                  <p className="font-medium text-slate-950">{event.action}</p>
                  <p>{event.actorLogin ?? 'system'} {'->'} {event.entityLabel ?? event.entityType}</p>
                  <p>{new Date(event.createdAt).toLocaleString('en-GB')}</p>
                </div>
              )) : <p>No audit events recorded for this user yet.</p>}
            </div>
          </article>
        </section>
      </section>
    </main>
  );
}
