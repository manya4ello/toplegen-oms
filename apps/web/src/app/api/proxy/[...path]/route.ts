import { cookies } from 'next/headers';
import { NextRequest, NextResponse } from 'next/server';
import { getServerApiUrl } from '@/lib/api';
import { clientIpHeaders } from '@/lib/client-ip';
import { SESSION_COOKIE_NAME } from '@/lib/session';
import { isPublicPath } from './public-paths';

const API_BASE_URL = getServerApiUrl();

function isResetPath(path: string) {
  return /^(?:portal\/)?auth\/reset-password\/?$/i.test(path);
}

function decodePath(value: string) {
  try { return decodeURIComponent(value); } catch { return value; }
}

/** Match the path fetch actually sends, including encoded characters and dot segments. */
function upstreamPath(segments: string[]): string | null {
  try {
    const decoded = segments.map(decodePath);
    const normalized = new URL(`/${decoded.map(encodeURIComponent).join('/')}`, 'http://path.invalid').pathname;
    const path = decodeURIComponent(normalized).replace(/^\//, '');
    // Reject ambiguous reset aliases instead of allowing an upstream decoder to
    // turn encoded separators or nested encodings into an unfiltered reset.
    let alias = segments.join('/');
    for (let i = 0; i < 5; i++) {
      const previous = alias;
      alias = decodePath(alias).replace(/\\/g, '/');
      const candidate = new URL(`/${alias}`, API_BASE_URL).pathname.replace(/^\//, '');
      if (isResetPath(candidate) && (!isResetPath(path) || decoded.some((part) => /[/\\]/.test(part)))) return null;
      if (!alias.includes('%') || alias === previous) break;
    }
    return normalized.slice(1);
  } catch {
    return null;
  }
}

async function proxyRequest(
  request: NextRequest,
  params: { path: string[] },
): Promise<NextResponse> {
  const pathSegments = upstreamPath(params.path);
  if (pathSegments === null) {
    return NextResponse.json({ message: 'Invalid path' }, { status: 400 });
  }
  const resetPath = isResetPath(decodeURIComponent(pathSegments));
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;

  if (!token && !isPublicPath(pathSegments)) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  const search = request.nextUrl.search;
  const identityHeaders = clientIpHeaders(request);
  if (!identityHeaders) {
    return NextResponse.json({ message: 'Verified client identity required' }, { status: 403 });
  }
  const upstreamUrl = `${API_BASE_URL}/${pathSegments}${search}`;

  const headers: Record<string, string> = {
    ...identityHeaders,
    'Content-Type': 'application/json',
  };

  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const contentType = request.headers.get('content-type');
  if (contentType) {
    headers['Content-Type'] = contentType;
  }

  // Forward the idempotency key so retries of create endpoints (e.g. returns)
  // dedupe server-side instead of creating duplicates (BUG-150 Codex follow-up).
  const idempotencyKey = request.headers.get('idempotency-key');
  if (idempotencyKey) {
    headers['Idempotency-Key'] = idempotencyKey;
  }

  let body: BodyInit | null = null;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const ct = contentType ?? '';
    // Multipart uploads (file upload) must be forwarded as raw bytes, not text
    if (ct.includes('multipart/form-data') || ct.includes('application/octet-stream')) {
      body = await request.arrayBuffer();
    } else {
      body = await request.text();
    }
  }

  if (resetPath && body !== null) {
    try {
      const resetBody = JSON.parse(typeof body === 'string' ? body : new TextDecoder().decode(body as ArrayBuffer));
      if (!resetBody || typeof resetBody !== 'object' || Array.isArray(resetBody)) throw new Error();
      delete resetBody.requestLoginRecovery;
      body = JSON.stringify(resetBody);
      headers['Content-Type'] = 'application/json';
    } catch {
      return NextResponse.json({ message: 'Invalid request' }, { status: 400 });
    }
  }

  const upstream = await fetch(upstreamUrl, {
    method: request.method,
    headers,
    body: body ?? undefined,
    cache: 'no-store',
    redirect: 'error',
  });

  const upstreamContentType = upstream.headers.get('content-type') ?? 'application/json';
  const isTextual =
    upstreamContentType.startsWith('application/json') ||
    upstreamContentType.startsWith('text/') ||
    upstreamContentType.includes('xml');

  // Preserve the original bytes, including Office ZIP MIME types containing "xml".
  const responseBody = await upstream.arrayBuffer();

  if (resetPath) {
    if (request.method === 'HEAD' || [204, 205, 304].includes(upstream.status)) {
      return new NextResponse(null, { status: upstream.status });
    }
    try {
      const result = JSON.parse(new TextDecoder().decode(responseBody));
      // Reset has a deliberately small browser contract; never return raw
      // upstream metadata or a recovery grant, even on error responses.
      return NextResponse.json(upstream.ok ? { ok: result.ok } : {
        message: typeof result.message === 'string' ? result.message : 'Unable to reset password',
      }, { status: upstream.status });
    } catch {
      return NextResponse.json({ message: 'Unable to reset password' }, { status: 502 });
    }
  }

  if (upstream.status === 402 && isTextual) {
    try {
      // Decode only for the existing tenant-blocked decision; pass-through uses the bytes.
      const body = JSON.parse(new TextDecoder().decode(responseBody));
      if (body?.code === 'TENANT_BLOCKED') {
        return NextResponse.redirect(new URL('/subscription-expired', request.url));
      }
    } catch {
      // not JSON — fall through to normal response
    }
  }

  const hasNoBody = request.method === 'HEAD' || [204, 205, 304].includes(upstream.status);
  const response = new NextResponse(hasNoBody ? null : responseBody, {
    status: upstream.status,
    statusText: upstream.statusText,
  });

  response.headers.set('Content-Type', upstreamContentType);
  const disposition = upstream.headers.get('content-disposition');
  if (disposition) response.headers.set('Content-Disposition', disposition);
  const csp = upstream.headers.get('content-security-policy');
  if (csp) response.headers.set('Content-Security-Policy', csp);
  const xcto = upstream.headers.get('x-content-type-options');
  if (xcto) response.headers.set('X-Content-Type-Options', xcto);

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
