/**
 * Client-side fetch utilities for Next.js API proxy routes (/api/...).
 *
 * Client components cannot call the backend directly — the session token lives
 * in an httpOnly cookie that client JS cannot read. The proxy routes in
 * `app/api/` extract the cookie server-side and forward it as a Bearer token.
 *
 * Use `proxyPost` instead of raw `fetch('/api/...')` for consistent error
 * handling and cookie forwarding across all client components.
 */

export class ProxyError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
  }
}

/**
 * POST to a Next.js API proxy route.
 * Throws `ProxyError` on HTTP or application-level errors.
 */
export async function proxyPost<T = { ok: boolean }>(
  path: string,
  body: unknown = {},
  options: { idempotencyKey?: string } = {},
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (options.idempotencyKey) {
    headers['Idempotency-Key'] = options.idempotencyKey;
  }
  const response = await fetch(path, {
    method: 'POST',
    headers,
    credentials: 'include',
    body: JSON.stringify(body),
  });

  const payload = (await response.json().catch(() => null)) as
    | ({ ok?: boolean; message?: string } & Partial<T>)
    | null;

  if (!response.ok) {
    throw new ProxyError(
      payload?.message ?? 'Request failed',
      response.status,
    );
  }

  return payload as T;
}
