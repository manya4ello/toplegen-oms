import { forwardQuotationLines } from '../quotation-lines-route';

export async function PATCH(
  request: Request,
  context: { params: Promise<{ quotationId: string }> },
) {
  return forwardQuotationLines(request, context);
}
