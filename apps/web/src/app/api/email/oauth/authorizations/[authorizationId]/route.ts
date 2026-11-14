import { NextRequest, NextResponse } from 'next/server';
import {
  connectorMutation,
  validConnectorId,
} from '../../../connectors/_shared';

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ authorizationId: string }> },
) {
  const { authorizationId } = await params;
  if (!validConnectorId(authorizationId)) {
    return NextResponse.json({ message: 'Authorization not found' }, { status: 404 });
  }
  return connectorMutation(
    request,
    `/email/oauth/authorizations/${encodeURIComponent(authorizationId)}`,
    'DELETE',
  );
}
