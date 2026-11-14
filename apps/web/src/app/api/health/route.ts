import { NextResponse } from 'next/server';
import { getServerApiUrl } from '@/lib/api';

export async function GET() {
  const apiUrl = getServerApiUrl();

  try {
    const res = await fetch(`${apiUrl}/health`, { cache: 'no-store' });
    const data = await res.json();
    return NextResponse.json(data, { status: 200 });
  } catch {
    return NextResponse.json(
      { status: 'error', db: false, ts: new Date().toISOString() },
      { status: 200 },
    );
  }
}
