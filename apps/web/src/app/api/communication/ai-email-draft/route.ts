import { participantForward } from '@/lib/participant-forward';

/** One bounded attempt: generating a draft can incur a provider charge. */
export function POST(request: Request) {
  return participantForward(request, '/communication/ai-email-draft', 'POST');
}
