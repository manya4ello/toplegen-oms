import { participantForward } from '@/lib/participant-forward';
export async function PATCH(request: Request, { params }: { params: Promise<{ rfqId: string }> }) {
  return participantForward(request, `/rfqs/${encodeURIComponent((await params).rfqId)}/participants`, 'PATCH', false, true);
}
