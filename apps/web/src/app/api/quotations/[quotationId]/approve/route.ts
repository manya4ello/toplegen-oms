import { forwardQuotationApproval } from '../approval-route';

export async function POST(
  request: Request,
  context: { params: Promise<{ quotationId: string }> },
) {
  return forwardQuotationApproval(request, context, 'approve');
}
