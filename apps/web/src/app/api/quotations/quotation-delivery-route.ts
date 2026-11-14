import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { ApiError, apiFetch } from '@/lib/api';
import { SESSION_COOKIE_NAME } from '@/lib/session';

type Action = 'context' | 'send' | 'lookup' | 'resolve';
type RouteContext = { params: Promise<{ quotationId?: string; deliveryId?: string }> };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CANDIDATE = /^(contact|channel):[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SEND_KEYS = new Set(['revisionId', 'revisionNo', 'generatedDocumentId', 'recipientCandidateId', 'senderIdentityId', 'language', 'subject', 'bodyText']);
const RESOLVE_KEYS = new Set(['decision', 'evidenceNote']);

function plainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, allowed: Set<string>) {
  return Object.keys(value).every((key) => allowed.has(key));
}

function validSend(value: unknown) {
  if (!plainRecord(value) || !exactKeys(value, SEND_KEYS)) return false;
  return typeof value.revisionId === 'string' && value.revisionId.trim().length > 0 && value.revisionId.trim().length <= 200 &&
    Number.isInteger(value.revisionNo) && Number(value.revisionNo) > 0 &&
    typeof value.generatedDocumentId === 'string' && UUID.test(value.generatedDocumentId) &&
    typeof value.recipientCandidateId === 'string' && CANDIDATE.test(value.recipientCandidateId) &&
    typeof value.senderIdentityId === 'string' && value.senderIdentityId.trim().length > 0 && value.senderIdentityId.trim().length <= 100 &&
    (value.language === 'en' || value.language === 'ru' || value.language === 'he') &&
    typeof value.subject === 'string' && value.subject.trim().length > 0 && value.subject.length <= 300 && !/[\r\n]/.test(value.subject) &&
    typeof value.bodyText === 'string' && value.bodyText.trim().length > 0 && value.bodyText.length <= 200_000;
}

function validResolve(value: unknown) {
  return plainRecord(value) && exactKeys(value, RESOLVE_KEYS) &&
    (value.decision === 'confirmed_delivered' || value.decision === 'confirmed_not_delivered') &&
    typeof value.evidenceNote === 'string' && value.evidenceNote.trim().length > 0 && value.evidenceNote.length <= 4_000;
}

export async function forwardQuotationDelivery(
  action: Action,
  request: Request,
  context: RouteContext,
) {
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
  if (!token) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  const params = await context.params;
  const id = action === 'context' || action === 'send' ? params.quotationId : params.deliveryId;
  if (!id || !UUID.test(id)) return NextResponse.json({ message: 'Invalid resource identifier' }, { status: 400 });

  let path: string;
  let init: RequestInit = { headers: { Authorization: `Bearer ${token}` } };
  if (action === 'context') {
    const language = new URL(request.url).searchParams.get('language');
    if (language && !['en', 'ru', 'he'].includes(language)) return NextResponse.json({ message: 'Invalid language' }, { status: 400 });
    path = `/quotations/${id}/delivery-context${language ? `?language=${language}` : ''}`;
  } else if (action === 'lookup') {
    path = `/quotations/deliveries/${id}/lookup`;
  } else {
    const key = request.headers.get('Idempotency-Key')?.trim();
    if (!key || key.length > 160 || /[\r\n]/.test(key)) return NextResponse.json({ message: 'A valid Idempotency-Key is required' }, { status: 400 });
    const body = (await request.json().catch(() => null)) as unknown;
    if (action === 'send' ? !validSend(body) : !validResolve(body)) return NextResponse.json({ message: 'Invalid quotation delivery command' }, { status: 400 });
    path = action === 'send' ? `/quotations/${id}/send` : `/quotations/deliveries/${id}/resolve`;
    const record = body as Record<string, unknown>;
    const normalized = action === 'send'
      ? { revisionId: String(record.revisionId).trim(), revisionNo: record.revisionNo, generatedDocumentId: String(record.generatedDocumentId).toLowerCase(), recipientCandidateId: String(record.recipientCandidateId), senderIdentityId: String(record.senderIdentityId).trim(), language: record.language, subject: String(record.subject).trim(), bodyText: String(record.bodyText).trim() }
      : { decision: record.decision, evidenceNote: String(record.evidenceNote).trim() };
    init = { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Idempotency-Key': key }, body: JSON.stringify(normalized) };
  }

  try {
    return NextResponse.json(await apiFetch(path, init));
  } catch (error) {
    if (error instanceof ApiError) return NextResponse.json(error.payload, { status: error.status });
    return NextResponse.json({ message: 'Quotation delivery service is temporarily unavailable' }, { status: 500 });
  }
}
