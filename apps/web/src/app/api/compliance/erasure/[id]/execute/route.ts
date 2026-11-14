import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { legacyMutationPost } from '@/lib/legacy-mutation-transport';
import { SESSION_COOKIE_NAME } from '@/lib/session';

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;

  if (!token) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  const { id } = await params;
  const body = await request.json().catch(() => null);

  try {
    const result = await legacyMutationPost(`/pii-erasure/jobs/${encodeURIComponent(id)}/execute`, token, body ?? {});
    return NextResponse.json(result.data, { status: result.status });
  } catch {
    return NextResponse.json({ code: 'OUTCOME_UNKNOWN', message: 'Outcome unknown; read the current job status before any further action' }, { status: 502 });
  }
}
