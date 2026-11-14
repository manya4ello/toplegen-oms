import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { ApiError, apiFetch } from '@/lib/api';
import { SESSION_COOKIE_NAME } from '@/lib/session';

export async function POST() {
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;

  if (!token) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  try {
    const result = await apiFetch<{
      persisted: number;
      warnings: string[];
      rates: unknown;
    }>('/currencies/rates/fetch', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({}),
    });

    // persisted=0 with warnings means upstream (Bank of Israel) was reachable but
    // returned nothing useful — surface that as a soft failure so the user sees it.
    if (result.persisted === 0) {
      return NextResponse.json({
        ok: false,
        message: result.warnings[0] ?? 'No rates were fetched from Bank of Israel',
        persisted: 0,
      }, { status: 200 });
    }

    return NextResponse.json({
      ok: true,
      persisted: result.persisted,
      warnings: result.warnings,
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return NextResponse.json({ message: error.message }, { status: error.status });
    }

    return NextResponse.json({ message: 'Unable to fetch rates' }, { status: 500 });
  }
}
