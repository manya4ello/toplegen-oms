import { NextResponse } from 'next/server';
import { ApiError, apiFetch } from '@/lib/api';
import { getPortalSessionToken } from '@/lib/session';

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const token = await getPortalSessionToken();
  if (!token) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  const { id } = await params;

  try {
    const body = await request.json();
    const result = await apiFetch(`/portal/shipments/${id}/confirm-delivery`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { Authorization: `Bearer ${token}` },
    });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof ApiError) {
      return NextResponse.json({ message: error.message }, { status: error.status });
    }
    return NextResponse.json({ message: 'Request failed' }, { status: 500 });
  }
}
