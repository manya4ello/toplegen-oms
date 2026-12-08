import { object, textValue } from './external-intake';

export class RequestError extends Error {
  constructor(readonly status: number, readonly code = '', readonly purchaseOrderId = '', readonly lineId = '') {
    super(status === 401 || status === 403 ? 'denied' : code === 'CUSTOMER_PO_TAX_ID_MISMATCH' ? 'buyerTaxMismatch' : code === 'INBOUND_PARENT_PRODUCT_UNMAPPED' ? 'unmappedParentProduct' : code.includes('PRECISION') ? 'invalidNumber' : code.includes('STALE') || code.includes('EXPIRED') ? 'expired' : 'error');
  }
}

/** Bound transport AND body consumption. Aborting a write does not undo its server effect. */
export async function requestIntake(path: string, init?: RequestInit): Promise<unknown> {
  const controller = new AbortController();
  const timeoutMs = !init?.method || init.method === 'GET' ? 15_000 : 30_000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error('timeout'));
      controller.abort();
    }, timeoutMs);
  });
  const abort = () => controller.abort();
  if (init?.signal?.aborted) controller.abort();
  init?.signal?.addEventListener('abort', abort, { once: true });
  try {
    return await Promise.race([deadline, (async () => {
      const response = await fetch(`/api/proxy/${path}`, { credentials: 'include', cache: 'no-store', ...init, signal: controller.signal });
      if (!response.ok) {
        const body = object(await response.json().catch(() => null));
        throw new RequestError(response.status, textValue(body.code), textValue(body.purchaseOrderId), textValue(body.lineId));
      }
      return response.json() as Promise<unknown>;
    })()]);
  } finally {
    clearTimeout(timer);
    init?.signal?.removeEventListener('abort', abort);
  }
}
