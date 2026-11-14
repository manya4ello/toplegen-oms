import { forwardQuotationDelivery } from '../../quotation-delivery-route';

export async function POST(request: Request, context: { params: Promise<{ quotationId: string }> }) {
  return forwardQuotationDelivery('send', request, context);
}
