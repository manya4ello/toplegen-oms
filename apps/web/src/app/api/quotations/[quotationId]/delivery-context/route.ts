import { forwardQuotationDelivery } from '../../quotation-delivery-route';

export async function GET(request: Request, context: { params: Promise<{ quotationId: string }> }) {
  return forwardQuotationDelivery('context', request, context);
}
