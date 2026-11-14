import { NextResponse } from 'next/server';
import { INTERNAL_SESSION_COOKIE_NAME } from '@/lib/session';

export async function POST() {
  const res = NextResponse.json({ ok: true });
  res.cookies.delete(INTERNAL_SESSION_COOKIE_NAME);
  return res;
}
