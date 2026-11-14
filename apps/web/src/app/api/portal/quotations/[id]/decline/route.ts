import { forwardPortalQuotationDecision } from '../../portal-quotation-decision-route';

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return forwardPortalQuotationDecision(request, { params }, 'decline');
}
