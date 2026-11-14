import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { normalizeICountDocument, providerDocType, type ICountSourceDocument } from './icount-document';
import { ICOUNT_LEDGER_LIMITS, LedgerClientLimitError, ledgerClientId, type LedgerBudget } from './icount-client-ledger';
import type {
  ICountAuthResponse,
  ICountBaseResponse,
  ICountClientDetailResponse,
  ICountClientListResponse,
  ICountCreateDocRequest,
  ICountCredentials,
  ICountDocCreateResponse,
  ICountDocListResponse,
  ICountDocTypeValue,
  ICountItemListResponse,
  ICountSupplierListResponse,
} from './icount.types';

const BASE_URL = 'https://api.icount.co.il/api/v3.php';

/** Data-read refusal; provider reasons can contain private account data. */
export class ICountApiError extends Error {
  constructor(readonly path: string) {
    super('ICOUNT_DATA_READ_FAILED');
    this.name = 'ICountApiError';
  }
}

/** Same canonical positive client identity used by the statement mirror. */
export function validICountClientId(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  try { return ledgerClientId(value); } catch { return null; }
}

/** Authentication for one run. A token does not require CID or a session SID. */
export interface ICountSession {
  cid?: string;
  /** Session id returned by auth/login. */
  sid?: string;
  /** For API token auth: passed as Authorization: Bearer header */
  apiToken?: string;
}

/** Select exactly one credential mode; never persist/forward stale secrets from another mode. */
export function normalizeICountCredentials(value: unknown): ICountCredentials {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new UnauthorizedException('ICOUNT_CREDENTIALS_INVALID');
  const input = value as Record<string, unknown>;
  if (input.cid !== undefined && typeof input.cid !== 'string') throw new UnauthorizedException('ICOUNT_CREDENTIALS_INVALID');
  const cid = typeof input.cid === 'string' ? input.cid.trim() : '';
  if (input.apiToken !== undefined) {
    if (typeof input.apiToken !== 'string' || !input.apiToken.trim()) throw new UnauthorizedException('ICOUNT_API_TOKEN_REQUIRED');
    return { ...(cid ? { cid } : {}), apiToken: input.apiToken.trim() };
  }
  if (!cid || typeof input.user !== 'string' || !input.user.trim() || typeof input.pass !== 'string' || !input.pass.trim()) {
    throw new UnauthorizedException('ICOUNT_LOGIN_CREDENTIALS_REQUIRED');
  }
  return { cid, user: input.user.trim(), pass: input.pass };
}

/**
 * Low-level iCount API client.
 * Supports two auth modes:
 *   - API token: passed as Authorization: Bearer header (no login call needed)
 *   - Session login: cid + user + pass → sid returned by auth/login
 */
@Injectable()
export class ICountClient {
  private readonly logger = new Logger(ICountClient.name);

  // ── Auth ──────────────────────────────────────────────────────────────────

  async authenticate(creds: ICountCredentials): Promise<ICountSession> {
    const credentials = normalizeICountCredentials(creds);
    if (credentials.apiToken) {
      // A data-capability probe verifies the access needed by this integration.
      const session: ICountSession = { ...(credentials.cid ? { cid: credentials.cid } : {}), apiToken: credentials.apiToken };
      const probe = await this.post<ICountBaseResponse | null>(
        'client/get_list',
        { cid: credentials.cid },
        session,
      );
      if (probe?.status !== true) throw new UnauthorizedException('ICOUNT_TOKEN_PROBE_FAILED');
      this.logger.log('iCount authenticated via API token');
      return session;
    }

    const res = await this.post<ICountAuthResponse | null>(
      'auth/login',
      { cid: credentials.cid, user: credentials.user, pass: credentials.pass },
      undefined,
    );

    if (res?.status !== true || typeof res.sid !== 'string' || !res.sid.trim()) throw new UnauthorizedException('ICOUNT_SESSION_LOGIN_FAILED');
    this.logger.log('iCount authenticated via session login');
    return { cid: credentials.cid, sid: res.sid };
  }

  // ── Data fetch ────────────────────────────────────────────────────────────

  async getClients(session: ICountSession): Promise<ICountClientListResponse> {
    return this.read<ICountClientListResponse>('client/get_list', { cid: session.cid }, session, 'clients', { status: true, clients: [] });
  }

  async getClientById(session: ICountSession, clientId: string | number): Promise<ICountClientDetailResponse> {
    const requestedId = validICountClientId(clientId);
    if (!requestedId) throw new ICountApiError('client/get');
    const response = await this.read<ICountClientDetailResponse>('client/get', { cid: session.cid, client_id: requestedId }, session);
    const returnedId = validICountClientId(response.client?.client_id);
    if (!response.client || typeof response.client !== 'object' || Array.isArray(response.client) ||
        !returnedId || returnedId !== requestedId ||
        !(response.client.company_name?.trim() || response.client.client_name?.trim())) throw new ICountApiError('client/get');
    return { ...response, client: { ...response.client, client_id: returnedId } };
  }

  /** A bounded read-only population scan, independent of the CRM importer. */
  async getLedgerClientIds(session: ICountSession, budget: LedgerBudget): Promise<string[]> {
    const ids: string[] = [];
    let expected: number | null = null;
    do {
      const response = await this.ledgerPost('client/get_list', session, {
        detail_level: 0, include_leads: false, list_type: 'array', limit: 100, offset: ids.length,
        sort_field: 'client_id', sort_order: 'ASC',
      }, budget) as { status?: boolean; clients_count?: unknown; clients?: Array<{ client_id?: unknown }> };
      const count = Number(response.clients_count);
      if (response.status !== true || !['number', 'string'].includes(typeof response.clients_count) || response.clients_count === '' ||
          !Number.isSafeInteger(count) || count < 0 || !Array.isArray(response.clients)) throw new Error('ICOUNT_LEDGER_CLIENT_PAGE');
      if (count > ICOUNT_LEDGER_LIMITS.clients) throw new LedgerClientLimitError(count);
      if (expected !== null && expected !== count) throw new Error('ICOUNT_LEDGER_CLIENT_DRIFT');
      expected = count;
      if (response.clients.length > 100 || ids.length + response.clients.length > count || (!response.clients.length && ids.length < count)) {
        throw new Error('ICOUNT_LEDGER_CLIENT_PAGE');
      }
      ids.push(...response.clients.map((client) => ledgerClientId(client.client_id)));
      if (new Set(ids).size !== ids.length) throw new Error('ICOUNT_LEDGER_CLIENT_DRIFT');
    } while (ids.length < (expected ?? 0));
    return ids;
  }

  async getClientLedger(session: ICountSession, clientId: string, startDate: string, endDate: string, budget: LedgerBudget): Promise<unknown> {
    const response = await this.ledgerPost('client/ledger', session, {
      client_id: ledgerClientId(clientId), start_date: startDate, end_date: endDate,
    }, budget) as { status?: boolean; client_ledger?: unknown };
    if (response.status !== true || !response.client_ledger) throw new Error('ICOUNT_LEDGER_FETCH_FAILED');
    return response.client_ledger;
  }

  private ledgerPost(path: string, session: ICountSession, body: object, budget: LedgerBudget): Promise<unknown> {
    if (Date.now() >= budget.deadline) throw new Error('ICOUNT_LEDGER_DEADLINE');
    if (budget.requests >= ICOUNT_LEDGER_LIMITS.requests) throw new Error('ICOUNT_LEDGER_REQUEST_LIMIT');
    budget.requests++;
    return this.post(path, { cid: session.cid, ...body }, session, { deadline: budget.deadline, maxBytes: ICOUNT_LEDGER_LIMITS.responseBytes });
  }

  async getSuppliers(session: ICountSession): Promise<ICountSupplierListResponse> {
    return this.read<ICountSupplierListResponse>('supplier/get_list', { cid: session.cid }, session, 'suppliers', { status: true, suppliers: [] });
  }

  async getItems(session: ICountSession): Promise<ICountItemListResponse> {
    return this.read<ICountItemListResponse>('item/get_list', { cid: session.cid }, session, 'items', { status: true, items: [] });
  }

  async getDocuments(
    session: ICountSession,
    docTypes?: ICountDocTypeValue[],
    fromDate?: string,
  ): Promise<ICountDocListResponse> {
    const start = fromDate ?? '1900-01-01';
    const end = new Date().toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !Number.isFinite(new Date(start).getTime()) || new Date(start).toISOString().slice(0, 10) !== start || start > end) {
      throw new Error('ICOUNT_INVALID_DATE_RANGE');
    }
    const collected = new Map<string, ReturnType<typeof normalizeICountDocument>>();
    let requests = 0;
    const visit = async (first: string, last: string): Promise<void> => {
      let offset = 0;
      let expectedCount: number | null = null;
      do {
        if (++requests > 200) throw new Error('ICOUNT_DOCUMENT_SCAN_LIMIT');
        const response = await this.post<{
          status: boolean; reason?: string; results_count?: number | string;
          results_list?: ICountSourceDocument[] | Record<string, ICountSourceDocument>;
        }>('doc/search', {
          cid: session.cid, start_date: first, end_date: last,
          ...(docTypes?.length ? { doctype: docTypes.map(providerDocType) } : {}),
          detail_level: 9, get_base_docs: true, max_results: 1000,
          limit: 200, offset, sort_field: 'timeissued', sort_order: 'ASC',
        }, session);
        if (response.status === false && response.reason === 'too_many_results') {
          if (first === last) throw new Error('ICOUNT_DOCUMENT_DAY_LIMIT');
          const firstMs = Date.parse(first), lastMs = Date.parse(last);
          const middle = new Date(firstMs + Math.floor((lastMs - firstMs) / 172800000) * 86400000).toISOString().slice(0, 10);
          const next = new Date(Date.parse(middle) + 86400000).toISOString().slice(0, 10);
          await visit(first, middle);
          await visit(next, last);
          return;
        }
        if (response.status === false && response.reason === 'no_results_found' && offset === 0) return;
        if (response.status !== true || !response.results_list) throw new Error('ICOUNT_DOCUMENT_SEARCH_FAILED');
        const count = Number(response.results_count);
        if (!Number.isSafeInteger(count) || count < 0 || (expectedCount !== null && count !== expectedCount)) {
          throw new Error('ICOUNT_DOCUMENT_SCAN_CHANGED');
        }
        expectedCount = count;
        const page = Array.isArray(response.results_list) ? response.results_list : Object.values(response.results_list);
        if ((page.length === 0 && offset < count) || page.length > 200 || offset + page.length > count) {
          throw new Error('ICOUNT_INCOMPLETE_DOCUMENT_PAGE');
        }
        for (const source of page) {
          const doc = normalizeICountDocument(source);
          if (collected.has(doc.doc_id) || doc.date < first || doc.date > last) throw new Error('ICOUNT_DOCUMENT_SCAN_CHANGED');
          collected.set(doc.doc_id, doc);
        }
        offset += page.length;
      } while (offset < (expectedCount ?? 0));
    };
    await visit(start, end);
    return { status: true, docs: [...collected.values()], scanThroughDate: end };
  }

  async getDocument(session: ICountSession, docId: string): Promise<ICountDocListResponse> {
    return this.read<ICountDocListResponse>('doc/get', { cid: session.cid, doc_id: docId }, session);
  }

  // ── Document creation ─────────────────────────────────────────────────────

  async createDocument(
    session: ICountSession,
    payload: ICountCreateDocRequest,
  ): Promise<ICountDocCreateResponse> {
    return this.post<ICountDocCreateResponse>('doc/create', { cid: session.cid, ...payload }, session);
  }

  // ── HTTP util ─────────────────────────────────────────────────────────────

  private async read<T extends ICountBaseResponse>(path: string, body: object, session: ICountSession, listField?: string, emptyResponse?: T): Promise<T> {
    const response = await this.post<T | null>(path, body, session);
    if (!response || typeof response !== 'object' || Array.isArray(response)) throw new ICountApiError(path);
    // Only collection reads can normalize an explicit, documented empty result.
    // Detail reads must remain failures so a short list row cannot replace them.
    if (listField && emptyResponse && response.status === false && response.reason === 'no_results_found') {
      return emptyResponse;
    }
    if (response.status !== true) throw new ICountApiError(path);
    if (listField) {
      const collection = (response as unknown as Record<string, unknown>)[listField];
      if (!collection || typeof collection !== 'object' || Object.values(collection).some((row) => !row || typeof row !== 'object' || Array.isArray(row))) {
        throw new ICountApiError(path);
      }
    }
    return response;
  }

  private async post<T>(path: string, body: object, session: ICountSession | undefined,
    bounds?: { deadline: number; maxBytes: number }): Promise<T> {
    const url = `${BASE_URL}/${path}`;

    this.logger.debug(`POST ${url}`);

    const bodyWithAuth: Record<string, unknown> = { ...body };
    if (typeof bodyWithAuth.cid !== 'string' || !bodyWithAuth.cid.trim()) delete bodyWithAuth.cid;
    if (session?.sid && !session.apiToken) bodyWithAuth.sid = session.sid;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };

    // For API token auth: pass as Authorization: Bearer header
    if (session?.apiToken) {
      headers['Authorization'] = `Bearer ${session.apiToken}`;
    }

    const timeout = bounds ? Math.max(1, Math.min(30_000, bounds.deadline - Date.now())) : 30_000;
    let res: Response;
    try {
      res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(bodyWithAuth),
        redirect: 'manual', signal: AbortSignal.timeout(timeout) });
    } catch { throw new Error('ICOUNT_REQUEST_FAILED'); }

    if (res.redirected || (res.status >= 300 && res.status < 400)) throw new Error('ICOUNT_UNEXPECTED_REDIRECT');

    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        throw new UnauthorizedException('ICOUNT_HTTP_UNAUTHORIZED');
      }
      throw new Error('ICOUNT_HTTP_FAILED');
    }

    if (!bounds) {
      try { return await res.json() as T; }
      catch { throw new Error('ICOUNT_RESPONSE_INVALID'); }
    }
    if (!res.body) throw new Error('ICOUNT_LEDGER_RESPONSE_BODY');
    const reader = res.body.getReader(), chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      while (true) {
        if (Date.now() >= bounds.deadline) throw new Error('ICOUNT_LEDGER_DEADLINE');
        const chunk = await reader.read();
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > bounds.maxBytes) throw new Error('ICOUNT_LEDGER_RESPONSE_LIMIT');
        chunks.push(chunk.value);
      }
    } catch (error) {
      await reader.cancel().catch(() => undefined);
      if (error instanceof Error && ['ICOUNT_LEDGER_DEADLINE', 'ICOUNT_LEDGER_RESPONSE_LIMIT'].includes(error.message)) throw error;
      throw new Error('ICOUNT_RESPONSE_INVALID');
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) as T; }
    catch { throw new Error('ICOUNT_RESPONSE_INVALID'); }
  }
}
