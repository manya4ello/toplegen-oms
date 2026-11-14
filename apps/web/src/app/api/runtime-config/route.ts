import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

export async function GET() {
  return NextResponse.json(
    {
      turnstileSiteKey: process.env.TOPLEGEN_TURNSTILE_SITE_KEY?.trim() || null,
    },
    {
      headers: {
        'Cache-Control': 'no-store',
      },
    },
  );
}
