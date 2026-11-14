import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { ApiError, apiFetch } from '@/lib/api';
import { SESSION_COOKIE_NAME } from '@/lib/session';

export async function POST(request: Request) {
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;

  if (!token) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  const body = await request.json().catch(() => null);

  try {
    const product = await apiFetch<{ product: { id: string } }>('/products', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify(body ?? {}),
    });

    return NextResponse.json({ productId: product.product.id });
  } catch (error) {
    if (error instanceof ApiError) {
      // BUG-228 (D6): forward the full payload, not just `message` — the web
      // reads a refusal's `code` (and fields like PRODUCT_TRACKING_LOCKED_BY_STOCK's
      // `held`) to show it by code, the same way the proxy route already does.
      return NextResponse.json(error.payload, { status: error.status });
    }

    return NextResponse.json({ message: 'Unable to create product' }, { status: 500 });
  }
}

