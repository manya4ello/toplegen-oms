import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Toplegen — B2B Trade Operations Platform',
  description:
    'The B2B trade OMS built from the ground up for small teams. AI assistant, messenger inbox, and accounting software integration built in.',
};

export default function LandingLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
