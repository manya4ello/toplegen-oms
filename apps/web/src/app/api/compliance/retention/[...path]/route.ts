import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { ApiError, apiFetch } from '@/lib/api';
import { SESSION_COOKIE_NAME } from '@/lib/session';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
async function proxy(request: Request, context: { params: Promise<{ path: string[] }> }) {
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
  if (!token) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  const { path } = await context.params;
  const route = path.join('/'), read = request.method === 'GET';
  const resourceId = path[1];
  const allowed = read ? ['catalog', 'execution', 'reports', 'holds', 'review-candidates'].includes(route) || (path.length === 2 && path[0] === 'reports' && typeof resourceId === 'string' && uuid.test(resourceId))
    : ['preview', 'holds', 'review-evidence', 'execution/pause', 'execution/activate'].includes(route) || (path.length === 3 && path[0] === 'holds' && typeof resourceId === 'string' && uuid.test(resourceId) && path[2] === 'release');
  if (!allowed) return NextResponse.json({ message: 'Not found' }, { status: 404 });
  try {
    const body = read ? undefined : await request.json();
    const query = new URL(request.url).searchParams;
    const forwarded = new URLSearchParams();
    for (const name of ['after', 'limit', 'source']) if (query.has(name)) forwarded.set(name, query.get(name)!);
    const data = await apiFetch(`/retention-policy/${route}${forwarded.size ? `?${forwarded}` : ''}`, {
      method: request.method, headers: { Authorization: `Bearer ${token}` }, ...(read ? {} : { body: JSON.stringify(body) }),
    });
    return NextResponse.json(data);
  } catch (error) {
    if (error instanceof ApiError) return NextResponse.json({ message: error.message }, { status: error.status });
    return NextResponse.json({ message: 'Retention request failed' }, { status: error instanceof SyntaxError ? 400 : 500 });
  }
}
export const GET = proxy;
export const POST = proxy;
