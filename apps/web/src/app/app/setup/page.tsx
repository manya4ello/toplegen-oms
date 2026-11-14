import { redirect } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import { getSessionToken } from '@/lib/session';
import { parseSetupStep } from '../onboarding-routes';
import { OnboardingWizard } from './wizard';

interface TenantRecord {
  id: string;
  name: string;
  country: string;
  defaultLocale: string;
  defaultCurrency: string;
  activeCurrencies: string[];
  plan: string;
  onboardingCompleted: boolean;
  createdAt: string;
}

interface SetupPageProps {
  searchParams: Promise<{ step?: string | string[] }>;
}

export default async function SetupPage({ searchParams }: SetupPageProps) {
  const token = await getSessionToken();
  if (!token) redirect('/login');

  const { step } = await searchParams;

  let tenant: TenantRecord;
  try {
    const data = await apiFetch<{ tenant: TenantRecord }>('/tenants/me', {
      headers: { Authorization: `Bearer ${token}` },
    });
    tenant = data.tenant;
  } catch {
    redirect('/app');
  }

  // If onboarding is already done, go to dashboard
  if (tenant.onboardingCompleted) {
    redirect('/app');
  }

  return (
    <div className="flex min-h-[calc(100vh-4rem)] items-start justify-center px-6 py-12">
      <OnboardingWizard tenant={tenant} initialStep={parseSetupStep(step)} />
    </div>
  );
}
