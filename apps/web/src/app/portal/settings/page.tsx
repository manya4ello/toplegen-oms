import { redirect } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import { getPortalSessionToken } from '@/lib/session';
import { PortalSettingsView } from './portal-settings-view';

export const metadata = { title: 'Settings | Toplegen Customer Portal' };

interface PortalMe {
  name: string;
  email: string;
  lang: string;
  telegramChatId?: string | null;
}

export default async function PortalSettingsPage() {
  const token = await getPortalSessionToken();
  if (!token) redirect('/portal/login');

  let me: PortalMe;
  try {
    me = await apiFetch<PortalMe>('/portal/me', {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    redirect('/portal/login');
  }

  return (
    <PortalSettingsView
      name={me.name}
      email={me.email}
      lang={me.lang}
      telegramChatId={me.telegramChatId ?? null}
    />
  );
}
