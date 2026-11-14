import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Service accounts | Toplegen' };

export default function ServiceAccountsLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
