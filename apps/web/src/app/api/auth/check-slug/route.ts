import { NextRequest, NextResponse } from 'next/server';
import { apiFetch, ApiError } from '@/lib/api';
import { isSingleCompanyWebDeployment } from '@/lib/deployment-profile';

export async function GET(request: NextRequest) {
  if (isSingleCompanyWebDeployment()) {
    return NextResponse.json(
      { message: 'Public registration is unavailable for this deployment.' },
      { status: 404 },
    );
  }
  const slug = request.nextUrl.searchParams.get('slug') ?? '';

  try {
    const result = await apiFetch<{ available: boolean }>(`/tenants/check-slug?slug=${encodeURIComponent(slug)}`);
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof ApiError) {
      return NextResponse.json({ available: false }, { status: error.status });
    }
    return NextResponse.json({ available: false });
  }
}
