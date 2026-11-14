import { NextResponse } from 'next/server';
import { getServerApiUrl } from '@/lib/api';

export async function POST(request: Request) {
  const body = (await request.json()) as { email?: string };

  const apiBase = getServerApiUrl();

  try {
    await fetch(`${apiBase}/internal-auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: body.email ?? '' }),
    });

    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ ok: true });
  }
}
