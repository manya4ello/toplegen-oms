import { forwardQuotationDelivery } from '../../../quotation-delivery-route';

export async function POST(request: Request, context: { params: Promise<{ deliveryId: string }> }) {
  return forwardQuotationDelivery('resolve', request, context);
}
