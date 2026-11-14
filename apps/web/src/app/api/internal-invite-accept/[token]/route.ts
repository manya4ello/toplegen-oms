import { NextRequest, NextResponse } from 'next/server';
import { getServerApiUrl } from '@/lib/api';

const API_BASE_URL = getServerApiUrl();

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  const body = await request.text();
  const res = await fetch(`${API_BASE_URL}/admin/staff/invite/${token}/accept`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    cache: 'no-store',
  });
  const data = await res.text();
  return new NextResponse(data, {
    status: res.status,
    headers: { 'Content-Type': 'application/json' },
  });
}
