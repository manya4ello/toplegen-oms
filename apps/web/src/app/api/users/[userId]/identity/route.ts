import { participantForward } from '@/lib/participant-forward';
export async function GET(request: Request, context: { params: Promise<{ userId: string }> }) {
  const { userId } = await context.params;
  return participantForward(request, `/users/${encodeURIComponent(userId)}/identity` + (new URL(request.url).searchParams.has('kind') ? `?kind=${encodeURIComponent(new URL(request.url).searchParams.get('kind')!)}` : ''), 'GET', false, false);
}
