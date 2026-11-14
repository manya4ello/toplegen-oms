import { forwardQuotationDelivery } from '../../../quotation-delivery-route';

export async function GET(request: Request, context: { params: Promise<{ deliveryId: string }> }) {
  return forwardQuotationDelivery('lookup', request, context);
}
