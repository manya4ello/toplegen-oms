// FEAT-092 — internal Tenants list (Brief 6).
// Server component fetches all tenants from the API and applies URL-driven
// filters in-memory (acceptable for < 100 tenants; server-side filters in
// `/admin/tenants` are a Phase 1.5 follow-up). DataTable renders columns
// with status / plan pills and trial-aging badges.

import { redirect } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import { getInternalSessionToken } from '@/lib/session';
import { TenantsList } from './tenants-list';

export async function generateMetadata() {
  return { title: 'Tenants | Toplegen Internal' };
}

interface TenantRecord {
  id: string;
  name: string;
  slug: string;
  country: string;
  defaultLocale: string;
  defaultCurrency: string;
  plan: string;
  status: string;
  onboardingCompleted: boolean;
  isTestTenant: boolean;
  frozenAt: string | null;
  trialEndsAt: string | null;
  createdAt: string;
}

interface PageProps {
  searchParams: Promise<{
    q?: string;
    status?: string;
    plan?: string;
    frozen?: string;
    test?: string;
    trialExpiringIn?: string;
  }>;
}

export default async function InternalTenantsPage({ searchParams }: PageProps) {
  const token = await getInternalSessionToken();
  if (!token) redirect('/internal/login');

  const sp = await searchParams;

  let tenants: TenantRecord[] = [];
  let error = false;
  try {
    const data = await apiFetch<{ items: TenantRecord[] }>('/admin/tenants', {
      headers: { Authorization: `Bearer ${token}` },
    });
    tenants = data.items;
  } catch {
    error = true;
  }

  // In-memory filters
  const filtered = applyFilters(tenants, sp);

  return (
    <TenantsList
      tenants={filtered}
      totalCount={tenants.length}
      filteredCount={filtered.length}
      searchValue={sp.q}
      hasError={error}
    />
  );
}

function applyFilters(tenants: TenantRecord[], sp: Awaited<PageProps['searchParams']>): TenantRecord[] {
  const q = sp.q?.toLowerCase().trim();
  const status = sp.status;
  const plan = sp.plan;
  const test = sp.test === '1';
  const trialExpiringIn = sp.trialExpiringIn;

  const now = Date.now();
  let cutoffMs: number | null = null;
  if (trialExpiringIn === '7d') cutoffMs = now + 7 * 86400_000;
  else if (trialExpiringIn === '14d') cutoffMs = now + 14 * 86400_000;

  return tenants.filter((t) => {
    if (q) {
      const hay = `${t.name} ${t.slug} ${t.country}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (status && t.status !== status) return false;
    if (plan && t.plan !== plan) return false;
    if (sp.frozen === '1' && !t.frozenAt) return false;
    if (sp.frozen === '0' && t.frozenAt) return false;
    if (test && !t.isTestTenant) return false;
    if (cutoffMs !== null) {
      if (!t.trialEndsAt) return false;
      const ends = new Date(t.trialEndsAt).getTime();
      if (ends < now || ends > cutoffMs) return false;
      if (t.status !== 'trial_active') return false;
    }
    return true;
  });
}
