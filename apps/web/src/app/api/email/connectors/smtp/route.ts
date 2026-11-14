import { NextRequest } from 'next/server';
import { connectorMutation } from '../_shared';

export async function POST(request: NextRequest) {
  return connectorMutation(request, '/email/smtp/connection', 'POST');
}
