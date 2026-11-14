import { participantForward } from '@/lib/participant-forward';
export async function PATCH(request: Request, context: { params: Promise<{ userId: string }> }) {
  const { userId } = await context.params;
  return participantForward(request, `/users/${encodeURIComponent(userId)}/identity/login`, 'PATCH', false, true);
}
