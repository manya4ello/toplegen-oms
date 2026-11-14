import { NextResponse } from 'next/server';
import { apiFetch } from '@/lib/api';
import { getSessionToken } from '@/lib/session';

export async function GET() {
  const token = await getSessionToken();
  if (!token) return NextResponse.json({ hasDemoData: false, hasRealData: false });

  try {
    const result = await apiFetch<{ hasDemoData: boolean; hasRealData: boolean }>('/admin/seed/status', {
      headers: { Authorization: `Bearer ${token}` },
    });
    return NextResponse.json(result);
  } catch {
    return NextResponse.json({ hasDemoData: false, hasRealData: false });
  }
}

export async function POST() {
  const token = await getSessionToken();
  if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const result = await apiFetch<{ seeded: string[] }>('/admin/seed', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    return NextResponse.json(result);
  } catch {
    return NextResponse.json({ error: 'Seed failed' }, { status: 500 });
  }
}

export async function DELETE() {
  const token = await getSessionToken();
  if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const result = await apiFetch<{ cleared: string[] }>('/admin/seed', {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    return NextResponse.json(result);
  } catch {
    return NextResponse.json({ error: 'Clear failed' }, { status: 500 });
  }
}
