import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { ApiError, apiFetch } from '@/lib/api';
import { SESSION_COOKIE_NAME } from '@/lib/session';

export async function POST(
  request: Request,
  context: { params: Promise<{ productId: string }> },
) {
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;

  if (!token) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  const { productId } = await context.params;
  const body = await request.json().catch(() => null);

  try {
    await apiFetch(`/products/${productId}`, {
      // BUG-146: API moved this edit endpoint from @Post to @Patch (commit
      // 1c876e2); forward as PATCH so saves don't 404.
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify(body ?? {}),
    });

    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof ApiError) {
      // BUG-228 (D6): forward the full payload, not just `message` — see the
      // matching comment in ../route.ts.
      return NextResponse.json(error.payload, { status: error.status });
    }

    return NextResponse.json({ message: 'Unable to update product' }, { status: 500 });
  }
}
