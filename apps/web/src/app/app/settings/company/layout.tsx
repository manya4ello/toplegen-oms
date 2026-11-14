import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Company Settings | Toplegen' };

export default function CompanySettingsLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
