import { participantForward } from '@/lib/participant-forward';
export async function forwardPortalQuotationDecision(request: Request, { params }: { params: Promise<{ id: string }> }, decision: 'accept' | 'decline' | 'discuss') {
  return participantForward(request, `/portal/quotations/${encodeURIComponent((await params).id)}/${decision}`, 'POST', true, true);
}