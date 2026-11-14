import { participantForward } from '@/lib/participant-forward';
export async function GET(request: Request, { params }: { params: Promise<{ quotationId: string }> }) {
  return participantForward(request, `/quotations/${encodeURIComponent((await params).quotationId)}/conversion-preview`, 'GET');
}
