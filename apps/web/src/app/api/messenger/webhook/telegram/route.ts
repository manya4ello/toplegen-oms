import { type NextRequest, NextResponse } from 'next/server';
import { getServerApiUrl } from '@/lib/api';

const API_URL = getServerApiUrl();

export async function POST(req: NextRequest) {
  const body = await req.text();
  const secret = req.headers.get('x-telegram-bot-api-secret-token');
  const res = await fetch(`${API_URL}/messenger/webhook/telegram`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(secret ? { 'X-Telegram-Bot-Api-Secret-Token': secret } : {}),
    },
    body,
  });
  const data = await res.text();
  return new NextResponse(data, { status: res.status });
}
