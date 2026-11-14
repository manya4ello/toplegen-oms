import { participantForward } from '@/lib/participant-forward';
type Context = { params: Promise<{ recordId: string }> };
export async function PATCH(request: Request, { params }: Context) {
  return participantForward(request, `/direct-trade-records/${encodeURIComponent((await params).recordId)}/financial-correction`, 'PATCH', false, true);
}
export async function GET(request: Request, { params }: Context) {
  return participantForward(request, `/direct-trade-records/${encodeURIComponent((await params).recordId)}/financial-correction`, 'GET', false, true);
}
