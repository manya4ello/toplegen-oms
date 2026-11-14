/**
 * Base URL resolution (FEAT-089 #1).
 *
 * Server-side (Node, e.g. Next.js SSR fetches):
 *   1. `API_URL_INTERNAL` — preferred. In containerised production this is
 *      the in-cluster URL like `http://oms-api:3001` (Docker DNS, no TLS,
 *      bypasses Cloudflare). Saves ~1.5k req/day to CF and the TLS handshake.
 *   2. `API_URL` — legacy override.
 *   3. `NEXT_PUBLIC_API_URL` — public URL fallback. Works but routes the
 *      server-side fetch through CF and back to ourselves.
 *
 * Client-side (browser):
 *   Always the same-origin `/api/proxy` BFF. This keeps the web image
 *   installation-agnostic and preserves the httpOnly session boundary.
 */
const SERVER_BASE_URL =
  process.env.API_URL_INTERNAL ??
  process.env.API_URL ??
  process.env.NEXT_PUBLIC_API_URL ??
  'http://localhost:4000';

const CLIENT_BASE_URL = '/api/proxy';

export function resolveBaseUrl(isBrowser = typeof window !== 'undefined'): string {
  return isBrowser ? CLIENT_BASE_URL : SERVER_BASE_URL;
}

/**
 * Resolve the API base URL for server-side fetches (Route Handlers under
 * `app/api/*`, server components, server actions). All such callers should
 * use this instead of reading env vars directly so the SSR-vs-public-URL
 * split stays in one place (FEAT-089 #1).
 */
export function getServerApiUrl(): string {
  return SERVER_BASE_URL;
}

export type ApiErrorPayload = { message?: unknown } & Record<string, unknown>;

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly payload: ApiErrorPayload = { message },
    public readonly sourceThrottled = false,
  ) {
    super(message);
  }
}

export async function apiFetch<T>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  const url = `${resolveBaseUrl()}${path}`;
  const maxRetries = 3;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const response = await fetch(url, {
        ...init,
        headers: {
          'Content-Type': 'application/json',
          ...(init?.headers ?? {}),
        },
        cache: 'no-store',
        signal: init?.signal ?? AbortSignal.timeout(15_000),
      });

      if (!response.ok) {
        // Retry 502/503/504 (API restarting)
        if ([502, 503, 504].includes(response.status) && attempt < maxRetries) {
          await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
          continue;
        }
        const body = (await response.json().catch(() => null)) as unknown;
        const payload =
          body && typeof body === 'object'
            ? (body as ApiErrorPayload)
            : { message: 'Request failed' };
        const message =
          typeof payload.message === 'string' ? payload.message : 'Request failed';
        throw new ApiError(message, response.status, payload,
          attempt === 0 && response.status === 429 &&
          response.headers.get('X-Auth-Source-Throttled') === '1');
      }

      return (await response.json()) as T;
    } catch (err) {
      // Don't retry client errors (4xx) — only network/timeout errors
      if (err instanceof ApiError) throw err;
      if (attempt === maxRetries) throw err;
      // Exponential backoff: 1s, 2s, 3s
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
    }
  }

  // Unreachable, but TypeScript needs it
  throw new Error('apiFetch: exhausted retries');
}
