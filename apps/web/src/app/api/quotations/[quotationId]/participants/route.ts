import { participantForward } from '@/lib/participant-forward';
export async function PATCH(request: Request, { params }: { params: Promise<{ quotationId: string }> }) {
  return participantForward(request, `/quotations/${encodeURIComponent((await params).quotationId)}/participants`, 'PATCH', false, true);
}
