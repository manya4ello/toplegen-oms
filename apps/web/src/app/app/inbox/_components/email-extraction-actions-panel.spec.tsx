import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { extractionActionsCopy } from '@/lib/i18n';
import { actionKinds, buildActionRequest, canUseAction, canPrepareAgain, ActionChanges, ActionReceipt, EmailExtractionActionsPanel } from './email-extraction-actions-panel';
import type { ReviewDocument, ReviewResponse } from './email-extraction-review-model';

jest.mock('@/components/providers', () => ({ useLocale: () => ({ locale: 'en' }) }));

const itemId = '11111111-1111-4111-8111-111111111111';
const proposalId = '22222222-2222-4222-8222-222222222222';
const review = {
  reviewId: '33333333-3333-4333-8333-333333333333', generation: 7, revision: 4, sourceHash: 'a'.repeat(64), originalSnapshotHash: 'b'.repeat(64), counterpartyRevision: 3,
  state: { items: [{ itemId, revision: 2, disposition: 'corrected', facts: { quantity: '2', unitPrice: '1.25', currencyCode: 'USD' }, productChoice: { kind: 'catalog', productId: 'product' } }], counterparty: { revision: 3, choice: { kind: 'company', companyId: 'company', contactId: null, selection: 'manual' } } },
  proposals: [{ id: proposalId, status: 'proposed', revision: 2, kind: 'product', itemId }],
} as unknown as ReviewDocument & ReviewResponse;
const fields = { responsibleUserId: 'employee', responsibleRoleCode: 'sales_manager', nextAction: 'Call customer', sourceNotes: 'Reviewed original', currencyCode: 'EUR', [`price:${itemId}`]: '19.12', [`reason:${itemId}`]: 'Agreed selling price', paymentTerms: 'Net 15', incoterm: 'EXW Haifa', validUntil: '2026-12-31', notes: '', decision: 'approved', reason: 'Customer written acceptance', sourceType: 'contract', sourceReference: 'OWNED-01', sourceIssuedAt: '', promisedDate: '2026-12-20', defaultName: 'Mill <script>', baseUom: 'pcs', isActive: 'true', 'role:customer': 'true', legalName: 'Legal', displayName: 'Display' };

describe('reviewed email action commands', () => {
  it.each([400, 409] as const)('preserves observed %s rejection across reload and permits a fresh preparation only after GET', knownRejection => {
    const pending = { prepare: { operationId: 'same-operation', operatorInput: { reason: 'Keep my draft' } }, confirm: null, stage: 'prepare' as const, basis: 'saved-review', knownRejection };
    const restored = JSON.parse(JSON.stringify(pending)) as typeof pending;
    expect(canPrepareAgain(null, restored)).toBe(false);
    expect(canPrepareAgain({ status: 'not_observed' }, restored)).toBe(true);
    expect(restored.prepare).toEqual(pending.prepare);
    expect(canPrepareAgain({ status: 'not_observed' }, { ...restored, knownRejection: undefined })).toBe(false);
  });
  it('never treats an uncertain or withheld result as permission to clear the pending operation', () => {
    const pending = { prepare: { operationId: 'uncertain' }, confirm: null, stage: 'prepare' as const, basis: 'saved-review' };
    expect(canPrepareAgain({ status: 'not_observed' }, pending)).toBe(false);
    expect(canPrepareAgain({ status: 'withheld' }, { ...pending, knownRejection: 409 })).toBe(false);
  });
  it.each(actionKinds)('builds exact %s intent from saved review without copying the extracted selling price', kind => {
    const request = buildActionRequest(review, { kind, selected: [itemId], fields, targetId: 'target', proposalId }, { id: 'target', updatedAt: '2026-10-24T00:00:00.000Z' }, 'c'.repeat(64));
    expect(request).toMatchObject({ kind, expectedOriginalHash: 'b'.repeat(64), expectedGeneration: 7, expectedReviewRevision: 4, expectedCounterpartyRevision: 3 });
    expect(request.operationId).toMatch(/^[0-9a-f-]{36}$/);
    if (kind.startsWith('quotation.') || kind.startsWith('sales_order.')) expect(request.operatorInput).toMatchObject({ currencyCode: 'EUR', sellingPrices: [{ originalItemId: itemId, unitPrice: '19.12', reason: 'Agreed selling price' }] });
    if (kind === 'company.create') expect(request.items).toEqual([]);
    else expect(request.items).toEqual([{ originalItemId: itemId, expectedRevision: 2 }]);
    if (kind.startsWith('sales_order.')) expect(JSON.stringify(request)).not.toContain('approvedByUserId');
  });
  it('allows product-only author to pin neutral counterparty revision without reading company details', () => {
    const hidden = { ...review, state: { ...review.state, counterparty: { status: 'withheld' as const } } };
    const request = buildActionRequest(hidden, { kind: 'product.create', selected: [itemId], fields, targetId: '', proposalId }, null);
    expect(request.expectedCounterpartyRevision).toBe(3);
    expect(canUseAction('product.create', ['inbox.read','inbox.write','products.read','products.write'])).toBe(true);
    expect(canUseAction('company.create', ['inbox.read','inbox.write','products.read','products.write'])).toBe(false);
  });
  it('never substitutes a source hash for a missing immutable original hash', () => {
    expect(() => buildActionRequest({ ...review, originalSnapshotHash: undefined }, { kind: 'rfq.create', selected: [itemId], fields, targetId: '', proposalId: '' }, null)).toThrow('basis');
  });
  it('requires a real target basis and never makes a target hash from UI rows', () => {
    expect(() => buildActionRequest(review, { kind: 'rfq.add', selected: [itemId], fields, targetId: 'target', proposalId: '' }, null)).toThrow('target');
  });
  it('supplier update never submits selling-price fields or modifies other supplier terms', () => {
    const target = { id: 'link', updatedAt: '2026-10-24T00:00:00.000Z', lastKnownPrice: '9.123456', currencyCode: 'ILS' };
    const request = buildActionRequest(review, { kind: 'supplier_price.update', selected: [itemId], fields, targetId: 'link', proposalId: '' }, target);
    expect(request.target).toEqual(target);
    expect(request.operatorInput).toEqual({ priceRole: 'supplier_purchase', reason: fields.reason });
  });
  it.each(['en','ru','he'] as const)('shows actual initial and added actors and escapes source text in %s', locale => {
    const html = renderToStaticMarkup(<ActionReceipt locale={locale} value={{ canonical: { entityType: 'sales_order', id: 'so' }, authorizationScopes: [{ kind: 'initial', actorName: 'Original actor', amount: '10', lineIds: ['old'] }, { kind: 'append', actorName: '<script>New actor</script>', amount: '20', lineIds: ['new'] }], preparedHash: 'HIDDEN_HASH', operationId: 'TRANSPORT_ID' }} />);
    expect(html).toContain('Original actor'); expect(html).toContain('&lt;script&gt;New actor&lt;/script&gt;');
    expect(html).not.toContain('HIDDEN_HASH'); expect(html).not.toContain('TRANSPORT_ID'); expect(html).toContain('/app/sales-orders/so');
  });
  it.each([['rfq', 'rfqs'], ['quotation', 'quotations'], ['sales_order', 'sales-orders'], ['product', 'products'], ['company', 'companies']])('links a created %s to its existing page', (entityType, page) => {
    const html = renderToStaticMarkup(<ActionReceipt locale="en" value={{ canonical: { entityType, id: 'x-1' } }} />);
    expect(html).toContain(`href="/app/${page}/x-1"`);
    const pageDir = path.join(__dirname, '..', '..', page);
    const detailPages = fs.existsSync(pageDir) ? fs.readdirSync(pageDir).filter(name => /^\[\w+\]$/.test(name) && fs.existsSync(path.join(pageDir, name, 'page.tsx'))) : [];
    expect(detailPages).toHaveLength(1);
  });
  it('shows exact proposed line quantities and supplier before/after without exposing transport metadata', () => {
    const html = renderToStaticMarkup(<ActionChanges locale="en" value={{ kind: 'supplier_price.update', source: { threadId: 'thread', messageId: 'message' }, nativeInput: { lines: [{ requestedText: 'Mill', quantity: '2.75', uom: 'pcs' }] }, operatorInput: { reason: 'Reviewed purchase' }, effects: { before: { price: '9.123456', currencyCode: 'ILS' }, after: { price: '8.222222', currencyCode: 'EUR' } } }} />);
    expect(html).toContain('2.75'); expect(html).toContain('9.123456'); expect(html).toContain('8.222222'); expect(html).toContain('/app/inbox?thread=thread');
  });
});

it.each([['en', 'Technical ID'], ['ru', 'Технический ID'], ['he', 'מזהה טכני']] as const)(
  'uses only visible employee choices for a %s RFQ effect', (locale, technical) => {
    const visible = '00000000-0000-4000-a000-000000000111';
    const withheld = '00000000-0000-4000-a000-000000000222';
    const html = renderToStaticMarkup(<ActionChanges locale={locale} users={[{ id: visible, label: 'Visible buyer' }]}
      value={{ kind: 'rfq.create', effects: { handoff: { fromUserId: withheld, toUserId: visible } } }} />);
    expect(html).toContain('Visible buyer');
    expect(html).toContain(technical);
    for (const id of [visible, withheld]) {
      expect(html).toContain(`<bdi dir="ltr">${id}</bdi></details>`);
    }
  });

describe('reviewed email action panel: separate consent, one write per stage, recovery by reading', () => {
  const endpoint = '/api/proxy/inbox/threads/t/messages/m/extraction';
  const c = extractionActionsCopy.en;
  const basis = [review.reviewId, review.generation, review.revision, review.sourceHash, review.originalSnapshotHash].join(':');
  const storageKey = `extraction-actions:v1:${endpoint}:tenant-1:user-1`;
  const permissions = ['inbox.read', 'inbox.write', 'products.read', 'rfq.read', 'rfq.write', 'companies.read'];
  const prepared = { status: 'prepared', actionId: 'action-1', preparedHash: 'd'.repeat(64), eligibility: { eligible: true, reason: null }, prepared: { operatorInput: {} } };
  const applied = { status: 'applied', receipt: { canonical: { entityType: 'rfq', id: 'rfq-1' } } };
  const writableReview = { ...review, historical: false, eligibility: { canReview: true, sourceFresh: true } };
  const draft = { kind: 'rfq.create', selected: [itemId], fields: {}, proposalId: '', targetId: '' };
  const originalFetch = global.fetch;
  const originalStorage = (global as { sessionStorage?: Storage }).sessionStorage;
  let store: Map<string, string>;
  let lookup: jest.Mock;
  let posts: Array<{ url: string; body: Record<string, unknown> }>;
  let postFailure: boolean;

  function json(body: unknown, status = 200) {
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  }
  function setup(pending: unknown) {
    store = new Map([[storageKey, JSON.stringify({ draft, pending })]]);
    (global as { sessionStorage?: unknown }).sessionStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    };
    posts = [];
    postFailure = false;
    lookup = jest.fn();
    global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        posts.push({ url, body: JSON.parse(String(init.body)) });
        return postFailure ? Promise.reject(new Error('acknowledgement lost')) : json(applied, 201);
      }
      if (url === '/api/proxy/auth/me') return json({ user: { id: 'user-1', tenantId: 'tenant-1', displayName: 'User', roles: ['sales_manager'], permissions } });
      if (url === '/api/proxy/tasks/assignees') return json({ items: [] });
      return lookup(url);
    }) as never;
  }
  afterEach(() => {
    global.fetch = originalFetch;
    (global as { sessionStorage?: unknown }).sessionStorage = originalStorage;
    jest.restoreAllMocks();
  });

  function harness() {
    const states: unknown[] = [], refs: unknown[] = [], deps: unknown[][] = [];
    let si = 0, ri = 0, ei = 0, effects: Array<() => void> = [];
    jest.spyOn(React, 'useState').mockImplementation(((initial: unknown) => {
      const i = si++;
      if (!(i in states)) states[i] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
      return [states[i], (value: unknown) => { states[i] = typeof value === 'function' ? (value as (v: unknown) => unknown)(states[i]) : value; }];
    }) as never);
    jest.spyOn(React, 'useRef').mockImplementation(((initial: unknown) => { const i = ri++; return refs[i] ?? (refs[i] = { current: initial }); }) as never);
    jest.spyOn(React, 'useId').mockReturnValue('actions-test');
    jest.spyOn(React, 'useEffect').mockImplementation(((effect: () => void, dependencies?: unknown[]) => {
      const i = ei++;
      if (!deps[i] || dependencies?.some((value, index) => !Object.is(value, deps[i]![index]))) { deps[i] = [...(dependencies ?? [])]; effects.push(effect); }
    }) as never);
    function render() {
      si = ri = ei = 0; effects = [];
      const tree = (EmailExtractionActionsPanel as unknown as (props: unknown) => unknown)({ endpoint, review: writableReview, blocked: false, senderHash: 'e'.repeat(64) });
      effects.forEach((effect) => effect());
      return tree as { props?: unknown };
    }
    function nodes(tree: any): any[] { return !tree?.props ? [] : [tree, ...[tree.props.children].flat(Infinity).flatMap(nodes)]; }
    function button(label: string) { return nodes(render()).find((n) => n.type === 'button' && n.props.children === label)?.props; }
    function consent() {
      const label = nodes(render()).find((n) => n.type === 'label' && nodes(n).some((m) => m.type === 'span' && m.props.children === c.consent));
      return nodes(label).find((n) => n.type === 'input').props;
    }
    async function settle() { for (let i = 0; i < 40; i++) await Promise.resolve(); return render(); }
    return { render, button, consent, settle, html: () => renderToStaticMarkup(render() as never) };
  }

  it('after a saved preparation the apply button stays disabled and writes nothing until the operator ticks consent, then sends one confirm with its own operation id', async () => {
    setup({ prepare: { operationId: 'prepare-op' }, confirm: null, stage: 'prepare', basis });
    lookup = jest.fn(() => json(prepared));
    const h = harness();
    h.render();
    await h.settle();

    expect(lookup).toHaveBeenCalledWith(`${endpoint}/actions?operationId=prepare-op`);
    expect(h.html()).toContain(c.prepared);
    expect(h.consent().checked).toBe(false);
    expect(h.button(c.confirm).disabled).toBe(true);
    h.button(c.confirm).onClick();
    await h.settle();
    expect(posts).toEqual([]);

    h.consent().onChange({ target: { checked: true } });
    expect(h.button(c.confirm).disabled).toBe(false);
    h.button(c.confirm).onClick();
    await h.settle();

    expect(posts).toHaveLength(1);
    expect(posts[0]!.url).toBe(`${endpoint}/actions/confirm`);
    expect(posts[0]!.body).toMatchObject({ actionId: 'action-1', preparedHash: 'd'.repeat(64), confirmed: true });
    expect(posts[0]!.body.operationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(posts[0]!.body.operationId).not.toBe('prepare-op');
    expect(h.html()).toContain(c.applied);
  });

  it.each([['applied', applied, c.applied], ['not_observed', { status: 'not_observed' }, c.not_observed]] as const)(
    'a lost confirm acknowledgement is recovered by reading (%s) and never re-sent by itself',
    async (_name, found, message) => {
      setup({ prepare: { operationId: 'prepare-op' }, confirm: null, stage: 'prepare', basis });
      lookup = jest.fn().mockReturnValueOnce(json(prepared)).mockReturnValue(json(found));
      const h = harness();
      h.render();
      await h.settle();
      h.consent().onChange({ target: { checked: true } });
      postFailure = true;
      h.button(c.confirm).onClick();
      await h.settle();

      expect(posts).toHaveLength(1);
      const confirmOperation = posts[0]!.body.operationId;
      expect(lookup).toHaveBeenLastCalledWith(`${endpoint}/actions?operationId=${confirmOperation}`);
      expect(h.html()).toContain(message);
      // Only an explicit click may repeat the identical saved request.
      await h.settle();
      expect(posts).toHaveLength(1);
      if (_name === 'not_observed') {
        postFailure = false;
        h.button(c.retry).onClick();
        await h.settle();
        expect(posts).toHaveLength(2);
        expect(posts[1]).toEqual(posts[0]);
      } else expect(h.button(c.retry)).toBeUndefined();
    },
  );

  it.each([
    ['prepare', { prepare: { operationId: 'prepare-op' }, confirm: null, stage: 'prepare' }, 'prepare-op', prepared, c.prepared],
    ['confirm', { prepare: { operationId: 'prepare-op' }, confirm: { actionId: 'action-1', preparedHash: 'd'.repeat(64), operationId: 'confirm-op', confirmed: true }, stage: 'confirm' }, 'confirm-op', applied, c.applied],
  ] as const)('reloading with a saved %s operation reads its result by operation id and sends no write', async (_stage, pending, operationId, found, message) => {
    setup({ ...pending, basis });
    lookup = jest.fn(() => json(found));
    const h = harness();
    h.render();
    await h.settle();

    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledWith(`${endpoint}/actions?operationId=${operationId}`);
    expect(posts).toEqual([]);
    expect(h.html()).toContain(message);
    if (_stage === 'prepare') expect(h.consent().checked).toBe(false);
  });
});
