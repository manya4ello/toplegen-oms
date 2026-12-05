import { NextResponse } from 'next/server';
import { getServerApiUrl } from '@/lib/api';
import { getSessionToken } from '@/lib/session';

const excelReportTypes = new Set([
  'sales', 'ar', 'ap', 'shipment-delays', 'open-obligations', 'rfq-conversion', 'margin',
]);

const API_BASE_URL = getServerApiUrl();

export async function GET(
  request: Request,
  { params }: { params: Promise<{ type: string }> },
) {
  const token = await getSessionToken();

  if (!token) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  const { type } = await params;
  if (!excelReportTypes.has(type)) {
    return NextResponse.json({ message: 'Unknown report type' }, { status: 404 });
  }
  const { search } = new URL(request.url);

  const upstream = await fetch(
    `${API_BASE_URL}/reports/${type}/export/excel${search}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );

  if (!upstream.ok) {
    return NextResponse.json(
      { message: 'Export failed' },
      { status: upstream.status },
    );
  }

  const buffer = await upstream.arrayBuffer();

  return new NextResponse(buffer, {
    status: 200,
    headers: {
      'Content-Type':
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename=report-${type}.xlsx`,
    },
  });
}
