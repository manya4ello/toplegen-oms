import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'User Management | Toplegen' };

export default function UsersSettingsLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
