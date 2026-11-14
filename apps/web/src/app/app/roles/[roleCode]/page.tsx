import Link from 'next/link';
import { redirect } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import type { RoleWorkspace } from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { RolePermissionsForm } from './role-permissions-form';
import { ENTITY_TYPE_LABEL, humanize } from '@/lib/labels';

interface PageProps {
  params: Promise<{ roleCode: string }>;
}

export default async function RoleDetailPage({ params }: PageProps) {
  const token = await getSessionToken();

  if (!token) {
    redirect('/login');
  }

  const { roleCode } = await params;
  let workspace: RoleWorkspace;

  try {
    workspace = await apiFetch<RoleWorkspace>(`/roles/${roleCode}/workspace`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    redirect('/app/roles');
  }

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-6xl gap-6">
        <header className="flex flex-col gap-4 rounded-lg border border-white/70 bg-white/85 p-6 shadow-[0_18px_60px_rgba(15,23,42,0.08)] md:flex-row md:items-center md:justify-between">
          <div>
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">Role workspace</p>
            <h1 className="mt-2 text-4xl font-semibold tracking-[-0.04em] text-balance">{workspace.role.displayName}</h1>
            <p className="mt-3 max-w-2xl text-sm leading-6 text-slate-600">{workspace.role.code} | {workspace.role.description}</p>
          </div>
          <div className="flex flex-wrap gap-3">
            <Link href="/app/audit" className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950">Open audit feed</Link>
            <Link href="/app/roles" className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950">Role list</Link>
          </div>
        </header>

        <section className="grid gap-6 lg:grid-cols-[1.05fr_0.95fr]">
          <article className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">Permission administration</p>
            <div className="mt-5 grid gap-3 text-sm leading-6 text-slate-700">
              <p>Assigned users: {workspace.role.assignedUsersCount}</p>
              <p>System role: {workspace.role.isSystem ? 'yes' : 'no'}</p>
              <p>Current permissions: {workspace.role.permissions.length}</p>
            </div>
            <div className="mt-6">
              <RolePermissionsForm
                roleCode={workspace.role.code}
                availablePermissions={workspace.availablePermissions}
                selectedPermissions={workspace.role.permissions}
              />
            </div>
          </article>

          <article className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">Assigned users</p>
            <div className="mt-4 grid gap-3 text-sm text-slate-700">
              {workspace.assignedUsers.length > 0 ? workspace.assignedUsers.map((user) => (
                <Link key={user.id} href={`/app/users/${user.id}`} className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 transition hover:border-slate-950 hover:bg-white">
                  <p className="font-medium text-slate-950">{user.displayName}</p>
                  <p>{user.login}</p>
                </Link>
              )) : <p>No users assigned to this role.</p>}
            </div>
          </article>
        </section>

        <section className="grid gap-6 lg:grid-cols-[1fr_1fr]">
          <article className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">Effective permissions</p>
            <div className="mt-4 flex flex-wrap gap-2">
              {workspace.role.permissions.map((permission) => <span key={permission} className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1.5 text-sm text-slate-700">{humanize(permission)}</span>)}
            </div>
          </article>

          <article className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">Audit trail</p>
            <div className="mt-4 grid gap-3 text-sm text-slate-700">
              {workspace.auditTrail.length > 0 ? workspace.auditTrail.map((event) => (
                <div key={event.id} className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3">
                  <p className="font-medium text-slate-950">{humanize(event.action)}</p>
                  <p>{event.actorLogin ?? 'system'} {'->'} {event.entityLabel ?? ENTITY_TYPE_LABEL[event.entityType] ?? humanize(event.entityType)}</p>
                  <p>{new Date(event.createdAt).toLocaleString('en-GB')}</p>
                </div>
              )) : <p>No role-specific audit events yet.</p>}
            </div>
          </article>
        </section>
      </section>
    </main>
  );
}