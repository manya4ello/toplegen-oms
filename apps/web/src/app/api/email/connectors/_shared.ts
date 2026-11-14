import { NextRequest, NextResponse } from 'next/server';
import { getServerApiUrl } from '@/lib/api';
import {
  applyConfidentialHeaders,
  isTrustedInitiation,
  sessionToken,
} from '../oauth/_shared';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function validConnectorId(value: string): boolean {
  return UUID_PATTERN.test(value);
}

export async function connectorMutation(
  request: NextRequest,
  path: string,
  method: 'POST' | 'DELETE',
  forwardHeaders: readonly string[] = [],
): Promise<NextResponse> {
  if (!isTrustedInitiation(request)) {
    return confidentialJson(
      { code: 'EMAIL_MUTATION_ORIGIN_INVALID', message: 'Request origin is invalid' },
      403,
    );
  }
  const token = sessionToken(request);
  if (!token) return confidentialJson({ message: 'Unauthorized' }, 401);
  let body: string | undefined;
  if (method === 'POST') {
    if (!request.headers.get('content-type')?.startsWith('application/json')) {
      return confidentialJson(
        { code: 'EMAIL_MUTATION_CONTENT_TYPE_INVALID', message: 'JSON request required' },
        415,
      );
    }
    body = await request.text();
  }
  try {
    const upstream = await fetch(`${getServerApiUrl()}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(request.headers.get('idempotency-key')
          ? { 'Idempotency-Key': request.headers.get('idempotency-key')! }
          : {}),
        ...Object.fromEntries(forwardHeaders.flatMap((name) => {
          const value = request.headers.get(name);
          return value ? [[name, value]] : [];
        })),
      },
      ...(body === undefined ? {} : { body }),
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    });
    const payload = await upstream.text();
    const response = new NextResponse(payload, { status: upstream.status });
    response.headers.set('Content-Type', 'application/json');
    applyConfidentialHeaders(response);
    return response;
  } catch {
    return confidentialJson(
      { code: 'EMAIL_MUTATION_UNAVAILABLE', message: 'Email settings are temporarily unavailable' },
      503,
    );
  }
}

function confidentialJson(body: Record<string, unknown>, status: number) {
  const response = NextResponse.json(body, { status });
  applyConfidentialHeaders(response);
  return response;
}
