import { redirect } from 'next/navigation';
import { headers } from 'next/headers';
import { getSessionToken } from '@/lib/session';
import { apiFetch } from '@/lib/api';
import { LoginContent } from './login-content';
import { TenantNotFound } from './tenant-not-found';
import { isSingleCompanyWebDeployment } from '@/lib/deployment-profile';
import { safeReturnTo } from '@/lib/safe-return-to';

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ returnTo?: string }> }) {
  const singleCompany = isSingleCompanyWebDeployment();
  const token = await getSessionToken();
  const requestedReturnTo = (await searchParams).returnTo;
  const returnTo = safeReturnTo(requestedReturnTo);

  if (token) {
    redirect(returnTo);
  }

  // If on a tenant subdomain, verify the tenant exists
  const headersList = await headers();
  const slug = headersList.get('x-tenant-slug');
  if (slug && !singleCompany) {
    let tenantMissing = false;
    try {
      const data = await apiFetch<{ available: boolean }>(
        `/tenants/check-slug?slug=${encodeURIComponent(slug)}`,
      );
      tenantMissing = data.available;
    } catch {
      // API error — let the login page render normally
    }
    // If slug is "available" it means no tenant exists with this slug.
    if (tenantMissing) return <TenantNotFound slug={slug} />;
  }

  return (
    <LoginContent registrationAvailable={!singleCompany} returnTo={returnTo} />
  );
}
