import { ICountApiError, ICountClient } from './icount.client';
const session = { apiToken: 'synthetic-token' };
const readers = [
  ['clients', (c: ICountClient) => c.getClients(session)],
  ['detail', (c: ICountClient) => c.getClientById(session, '42')],
  ['suppliers', (c: ICountClient) => c.getSuppliers(session)],
  ['items', (c: ICountClient) => c.getItems(session)],
  ['document detail', (c: ICountClient) => c.getDocument(session, 'd-1')],
] as const;
function answer(body: unknown) { global.fetch = jest.fn().mockImplementation(async () => new Response(JSON.stringify(body), { status: 200 })); }
describe('iCount strict data reads (#36)', () => {
  const saved = global.fetch;
  afterEach(() => { global.fetch = saved; });
  it.each(readers)('rejects HTTP200 refusal for %s without exposing provider reason', async (_name, call) => {
    answer({ status: false, reason: 'PRIVATE PROVIDER DATA' });
    const error: unknown = await call(new ICountClient()).catch((value: unknown) => value);
    expect(error).toBeInstanceOf(ICountApiError);
    expect((error as Error).message).toBe('ICOUNT_DATA_READ_FAILED');
    expect(JSON.stringify(error)).not.toContain('PRIVATE PROVIDER DATA');
  });
  it.each([{}, { status: null }, { status: 'true' }, { status: 1 }, null, []])('rejects malformed envelope %j', async (body) => {
    answer(body); await expect(new ICountClient().getClients(session)).rejects.toThrow('ICOUNT_DATA_READ_FAILED');
  });
  it.each([undefined, null, 'not a list', [null], [3]])('rejects malformed collection %j', async (clients) => {
    answer({ status: true, clients }); await expect(new ICountClient().getClients(session)).rejects.toThrow('ICOUNT_DATA_READ_FAILED');
  });
  it.each([
    ['clients', (c: ICountClient) => c.getClients(session), 'clients'],
    ['suppliers', (c: ICountClient) => c.getSuppliers(session), 'suppliers'],
    ['items', (c: ICountClient) => c.getItems(session), 'items'],
  ] as const)('normalizes explicit empty %s collection', async (_name, call, field) => {
    answer({ status: false, reason: 'no_results_found' });
    await expect(call(new ICountClient())).resolves.toEqual({ status: true, [field]: [] });
  });
  it('preserves bounded doc/search no-results and sanitized failure branches', async () => {
    answer({ status: false, reason: 'no_results_found' });
    await expect(new ICountClient().getDocuments(session, undefined, '2026-11-01')).resolves.toMatchObject({ status: true, docs: [] });
    answer({ status: false, reason: 'PRIVATE PROVIDER DATA' });
    await expect(new ICountClient().getDocuments(session)).rejects.toThrow('ICOUNT_DOCUMENT_SEARCH_FAILED');
  });
  it.each([{ status: false, reason: 'no_results_found' }, { status: true }, { status: true, client: { client_id: '99', client_name: 'Other' } },
    { status: true, client: { client_name: 'Valid name without identity', vat_id: 'SYNTHETIC-TAX' } },
    { status: true, client: { client_id: '42' } }])('rejects unusable detail %j', async (body) => {
    answer(body); await expect(new ICountClient().getClientById(session, '42')).rejects.toThrow('ICOUNT_DATA_READ_FAILED');
  });
  it.each([undefined, null, '', '  ', {}, [], 0, -1, 1.5, Infinity])('rejects nonidentity request %j before sending any provider request', async (id) => {
    answer({ status: true, client: { client_name: 'Valid name without identity', vat_id: 'SYNTHETIC-TAX' } });
    await expect(new ICountClient().getClientById(session, id as never)).rejects.toThrow('ICOUNT_DATA_READ_FAILED');
    expect(global.fetch).not.toHaveBeenCalled();
  });
  it('accepts scalar numeric/string representations of the same canonical ID without persisting a number as externalId', async () => {
    answer({ status: true, client: { client_id: 42, client_name: 'Synthetic full detail' } });
    await expect(new ICountClient().getClientById(session, '42')).resolves.toMatchObject({ client: { client_id: '42' } });
    await expect(new ICountClient().getClientById(session, 42)).resolves.toMatchObject({ client: { client_id: '42' } });
  });
  it('preserves full successful list and detail records', async () => {
    const client = { client_id: '42', client_name: 'Synthetic', city: 'Haifa', country: 'IL' };
    answer({ status: true, clients: { '42': client } });
    await expect(new ICountClient().getClients(session)).resolves.toEqual({ status: true, clients: { '42': client } });
    answer({ status: true, client });
    await expect(new ICountClient().getClientById(session, '42')).resolves.toEqual({ status: true, client });
  });
  it('keeps document-create refusal raw for billing PROVIDER_REJECTED classification', async () => {
    answer({ status: false, reason: 'synthetic refusal' });
    await expect(new ICountClient().createDocument(session, { doc_type: 'invoice' } as never)).resolves.toEqual({ status: false, reason: 'synthetic refusal' });
  });
});
