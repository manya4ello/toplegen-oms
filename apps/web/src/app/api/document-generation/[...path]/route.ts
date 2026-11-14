import { cookies } from 'next/headers';
import { NextRequest, NextResponse } from 'next/server';
import { getServerApiUrl } from '@/lib/api';
import { SESSION_COOKIE_NAME } from '@/lib/session';

// BUG-145: the document-generation panels (generate / mark-sent / download /
// template editor) POST/GET to `/api/document-generation/...`, but no BFF route
// existed there — only the generic `/api/proxy` catch-all — so every call 404'd
// and "Generate" always failed. This dedicated catch-all forwards to the API's
// document-generation routes with auth, preserving binary responses (the
// generated HTML/PDF download).

const API_BASE_URL = getServerApiUrl();

async function proxyRequest(
  request: NextRequest,
  params: { path: string[] },
): Promise<NextResponse> {
  const pathSegments = params.path.join('/');
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;

  if (!token) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  const search = request.nextUrl.search;
  const upstreamUrl = `${API_BASE_URL}/document-generation/${pathSegments}${search}`;

  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  const contentType = request.headers.get('content-type');
  if (contentType) headers['Content-Type'] = contentType;

  let body: BodyInit | null = null;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const ct = contentType ?? '';
    if (ct.includes('multipart/form-data') || ct.includes('application/octet-stream')) {
      body = await request.arrayBuffer();
    } else {
      body = await request.text();
    }
  }

  const upstream = await fetch(upstreamUrl, {
    method: request.method,
    headers,
    body: body ?? undefined,
    cache: 'no-store',
  });

  const upstreamContentType =
    upstream.headers.get('content-type') ?? 'application/json';

  // BUG-144: preserve the security headers the API sets on the inline HTML
  // download (CSP sandbox + nosniff) so embedded <script> can't execute in the
  // browser — otherwise the proxy would strip them and reintroduce the XSS.
  const copySecurityHeaders = (res: NextResponse) => {
    const csp = upstream.headers.get('content-security-policy');
    if (csp) res.headers.set('Content-Security-Policy', csp);
    const xcto = upstream.headers.get('x-content-type-options');
    if (xcto) res.headers.set('X-Content-Type-Options', xcto);
    const disposition = upstream.headers.get('content-disposition');
    if (disposition) res.headers.set('Content-Disposition', disposition);
  };

  // MIME names containing "xml" also include binary Office ZIP formats.
  // Preserve every upstream body as bytes instead of decoding and re-encoding.
  const responseBody = await upstream.arrayBuffer();
  const response = new NextResponse(responseBody, {
    status: upstream.status,
    statusText: upstream.statusText,
  });
  response.headers.set('Content-Type', upstreamContentType);
  copySecurityHeaders(response);
  return response;
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> },
) {
  return proxyRequest(request, await params);
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> },
) {
  return proxyRequest(request, await params);
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> },
) {
  return proxyRequest(request, await params);
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> },
) {
  return proxyRequest(request, await params);
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> },
) {
  return proxyRequest(request, await params);
}
