import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { ApiError, apiFetch } from '@/lib/api';
import { SESSION_COOKIE_NAME } from '@/lib/session';

export async function POST(
  _request: Request,
  context: { params: Promise<{ rfqId: string }> },
) {
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;

  if (!token) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  const { rfqId } = await context.params;

  try {
    const quotation = await apiFetch<{ quotation: { id: string } }>(
      `/quotations/from-rfq/${rfqId}`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      },
    );

    return NextResponse.json({ quotationId: quotation.quotation.id });
  } catch (error) {
    if (error instanceof ApiError) {
      return NextResponse.json({ message: error.message }, { status: error.status });
    }

    return NextResponse.json(
      { message: 'Unable to create quotation from RFQ' },
      { status: 500 },
    );
  }
}
