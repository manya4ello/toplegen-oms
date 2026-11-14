import { redirect } from 'next/navigation';

export default function LegacyGmailSettingsRedirect() {
  redirect('/app/settings/email?scope=personal');
}
