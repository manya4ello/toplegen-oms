import { redirect } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import { getInternalSessionToken } from '@/lib/session';
import type { InternalStaffUser } from '@/lib/session';
import { ProfileForm } from './profile-form';

export async function generateMetadata() {
  return { title: 'Profile Settings | Toplegen Internal' };
}

export default async function InternalProfilePage() {
  const token = await getInternalSessionToken();
  if (!token) redirect('/internal/login');

  let user: InternalStaffUser | null = null;
  try {
    const data = await apiFetch<{ user: InternalStaffUser }>('/internal-auth/me', {
      headers: { Authorization: `Bearer ${token}` },
    });
    user = data.user;
  } catch {
    redirect('/internal/login');
  }

  if (!user) redirect('/internal/login');

  return (
    <main className="p-8">
      <div className="mb-8">
        <p className="mb-1 font-mono text-[10px] uppercase tracking-[0.22em] text-slate-400">
          Settings
        </p>
        <h1 className="text-2xl font-semibold text-slate-950 dark:text-slate-50">
          Profile Settings
        </h1>
        <p className="mt-1 text-sm text-slate-500">
          Manage your display name and password
        </p>
      </div>

      <ProfileForm displayName={user.displayName} login={user.login} role={user.role} />
    </main>
  );
}
