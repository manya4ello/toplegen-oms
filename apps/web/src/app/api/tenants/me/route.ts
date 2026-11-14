import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { ApiError, apiFetch } from '@/lib/api';
import { SESSION_COOKIE_NAME } from '@/lib/session';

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

export async function GET() {
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;

  if (!token) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  try {
    const result = await apiFetch<{ tenant: TenantRecord }>('/tenants/me', {
      headers: { Authorization: `Bearer ${token}` },
    });

    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof ApiError) {
      return NextResponse.json({ message: error.message }, { status: error.status });
    }

    return NextResponse.json({ message: 'Failed to load tenant' }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;

  if (!token) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  const body = await request.json().catch(() => null);

  try {
    const result = await apiFetch<{ tenant: TenantRecord }>('/tenants/me', {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify(body ?? {}),
    });

    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof ApiError) {
      return NextResponse.json({ message: error.message }, { status: error.status });
    }

    return NextResponse.json({ message: 'Failed to update tenant' }, { status: 500 });
  }
}
