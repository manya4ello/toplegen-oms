import { redirect } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import { getInternalSessionToken } from '@/lib/session';
import { AlertSettingsForm } from './alert-settings-form';

export async function generateMetadata() {
  return { title: 'Alert Settings | Toplegen Internal' };
}

interface AlertSettings {
  botTokenConfigured: boolean;
  chatId: string | null;
}

export default async function AlertSettingsPage() {
  const token = await getInternalSessionToken();
  if (!token) redirect('/internal/login');

  let settings: AlertSettings = { botTokenConfigured: false, chatId: null };
  try {
    settings = await apiFetch<AlertSettings>('/admin/platform-settings/alerts', {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    // show empty form on error
  }

  return (
    <main className="p-8">
      <div className="mb-8">
        <p className="mb-1 font-mono text-[10px] uppercase tracking-[0.22em] text-slate-400">System</p>
        <h1 className="text-2xl font-semibold text-slate-900 dark:text-slate-100">Alert Settings</h1>
        <p className="mt-1 text-sm text-slate-500">
          Configure the Telegram bot used for system uptime alerts.
          This bot is separate from the business Telegram integration.
        </p>
      </div>
      <AlertSettingsForm initialSettings={settings} />
    </main>
  );
}
