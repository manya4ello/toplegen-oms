import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { ApiError, apiFetch } from '@/lib/api';
import { SESSION_COOKIE_NAME } from '@/lib/session';

export type QuotationApprovalRouteAction = 'request' | 'approve' | 'reject';

const ACTION_PATH: Record<QuotationApprovalRouteAction, string> = {
  request: 'request-approval',
  approve: 'approve',
  reject: 'reject-approval',
};

type ApprovalRouteContext = {
  params: Promise<{ quotationId: string }>;
};

interface ApprovalCommand {
  revisionId: string;
  revisionNo: number;
  revisionSnapshotHash?: string;
  reason?: string;
}

const MAX_APPROVAL_REASON_LENGTH = 1000;

function validPlainText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= MAX_APPROVAL_REASON_LENGTH &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return character === '<' || character === '>' || code < 32 || code === 127;
    })
  );
}

function exactKeys(value: Record<string, unknown>, allowed: string[]): boolean {
  const allowedSet = new Set(allowed);
  return Object.keys(value).every((key) => allowedSet.has(key));
}

function invalidCommand(
  value: unknown,
  action: QuotationApprovalRouteAction,
): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return true;
  const record = value as Record<string, unknown>;
  const command = value as Partial<ApprovalCommand>;
  const allowed =
    action === 'request'
      ? ['revisionId', 'revisionNo', 'revisionSnapshotHash', 'reason']
      : ['revisionId', 'revisionNo', 'reason'];
  if (
    !exactKeys(record, allowed) ||
    typeof command.revisionId !== 'string' ||
    command.revisionId.trim().length === 0 ||
    !Number.isInteger(command.revisionNo) ||
    Number(command.revisionNo) < 1
  ) {
    return true;
  }
  if (command.reason !== undefined && !validPlainText(command.reason)) {
    return true;
  }
  if (
    action === 'request' &&
    (typeof command.revisionSnapshotHash !== 'string' ||
      !/^[0-9a-f]{64}$/i.test(command.revisionSnapshotHash))
  ) {
    return true;
  }
  return action === 'reject' && !validPlainText(command.reason);
}

export async function forwardQuotationApproval(
  request: Request,
  context: ApprovalRouteContext,
  action: QuotationApprovalRouteAction,
) {
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
  if (!token) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  const idempotencyKey = request.headers.get('Idempotency-Key')?.trim();
  if (
    !idempotencyKey ||
    idempotencyKey.length > 160 ||
    /[\r\n]/.test(idempotencyKey)
  ) {
    return NextResponse.json(
      { message: 'A valid Idempotency-Key is required' },
      { status: 400 },
    );
  }

  const body = (await request.json().catch(() => null)) as unknown;
  if (invalidCommand(body, action)) {
    return NextResponse.json(
      {
        message:
          action === 'reject'
            ? 'Revision and rejection reason are required'
            : 'A valid quotation revision is required',
      },
      { status: 400 },
    );
  }

  const validBody = body as ApprovalCommand;

  const command: ApprovalCommand = {
    revisionId: validBody.revisionId.trim(),
    revisionNo: validBody.revisionNo,
    ...(action === 'request' && validBody.revisionSnapshotHash
      ? { revisionSnapshotHash: validBody.revisionSnapshotHash.toLowerCase() }
      : {}),
    ...(typeof validBody.reason === 'string' && validBody.reason.trim()
      ? { reason: validBody.reason.trim() }
      : {}),
  };
  const { quotationId } = await context.params;

  try {
    const result = await apiFetch(
      `/quotations/${encodeURIComponent(quotationId)}/${ACTION_PATH[action]}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify(command),
      },
    );
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof ApiError) {
      return NextResponse.json(error.payload, { status: error.status });
    }
    return NextResponse.json(
      { message: 'Quotation approval service is temporarily unavailable' },
      { status: 500 },
    );
  }
}
