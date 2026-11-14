import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { ApiError, apiFetch } from '@/lib/api';
import { SESSION_COOKIE_NAME } from '@/lib/session';

async function getToken() {
  const store = await cookies();
  return store.get(SESSION_COOKIE_NAME)?.value;
}

function apiErrorResponse(error: ApiError) {
  return NextResponse.json(error.payload, { status: error.status });
}

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ tokenId: string }> },
) {
  const token = await getToken();
  if (!token) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  const { tokenId } = await params;

  try {
    const result = await apiFetch<unknown>(`/api/v1/tokens/${encodeURIComponent(tokenId)}/rotate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof ApiError) {
      return apiErrorResponse(error);
    }
    return NextResponse.json({ message: 'Failed to rotate API token' }, { status: 500 });
  }
}
