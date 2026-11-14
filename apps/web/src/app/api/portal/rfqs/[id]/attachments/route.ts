import { NextResponse } from 'next/server';
import { getServerApiUrl } from '@/lib/api';
import { getPortalSessionToken } from '@/lib/session';

// BUG-115: forward a multipart file upload from the portal RFQ form to the API.
// We re-post the parsed FormData (not apiFetch, which is JSON-only) so fetch sets
// the multipart boundary itself; the portal session token authorizes the call.
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const token = await getPortalSessionToken();
  if (!token) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  const { id } = await params;
  const formData = await request.formData();

  try {
    const res = await fetch(
      `${getServerApiUrl()}/portal/rfqs/${encodeURIComponent(id)}/attachments`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      },
    );
    const data = (await res.json().catch(() => null)) as unknown;
    return NextResponse.json(data ?? { message: 'Upload failed' }, {
      status: res.status,
    });
  } catch {
    return NextResponse.json({ message: 'Upload failed' }, { status: 502 });
  }
}
