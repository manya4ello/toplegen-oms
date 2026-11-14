import { NextResponse } from 'next/server';
import { getServerApiUrl } from '@/lib/api';

export async function POST(request: Request) {
  const body = (await request.json()) as { token?: string; newPassword?: string };

  const apiBase = getServerApiUrl();

  const res = await fetch(`${apiBase}/internal-auth/reset-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      token: body.token ?? '',
      newPassword: body.newPassword ?? '',
    }),
  });

  if (!res.ok) {
    const err = (await res.json().catch(() => null)) as { message?: string } | null;
    return NextResponse.json(
      { message: err?.message ?? 'Unable to reset password' },
      { status: res.status },
    );
  }

  const data = await res.json();
  return NextResponse.json(data);
}
