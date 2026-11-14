import { NextResponse } from 'next/server';
import { clientIpHeaders } from '@/lib/client-ip';
import { apiFetch, ApiError } from '@/lib/api';
import { setLoginRecoveryCookie } from '@/lib/login-recovery-cookie';

export async function POST(request: Request) {
  const identityHeaders = clientIpHeaders(request);
  if (!identityHeaders) {
    return NextResponse.json({ message: 'Verified client identity required' }, { status: 403 });
  }
  const body = (await request.json()) as { token?: string; newPassword?: string };

  try {
    const result = await apiFetch<{ ok: boolean; loginRecoveryGrant?: string }>('/portal/auth/reset-password', {
      method: 'POST',
      headers: identityHeaders,
      redirect: 'error',
      body: JSON.stringify({
        token: body.token ?? '',
        newPassword: body.newPassword ?? '',
        requestLoginRecovery: true,
      }),
    });

    const response = NextResponse.json({ ok: result.ok });
    if (result.ok && result.loginRecoveryGrant) {
      setLoginRecoveryCookie(response, 'portal', result.loginRecoveryGrant);
    }
    return response;
  } catch (error) {
    if (error instanceof ApiError) {
      return NextResponse.json({ message: error.message }, { status: error.status });
    }

    return NextResponse.json(
      { message: 'Unable to reset password' },
      { status: 500 },
    );
  }
}
