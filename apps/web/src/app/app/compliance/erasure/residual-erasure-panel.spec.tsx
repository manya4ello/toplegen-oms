import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { appendRange, codePointRange, blocksResidualReview, ResidualErasurePanel } from './residual-erasure-panel';
import { residualCopy } from './residual-erasure-copy';
let mockLocale: 'en' | 'ru' | 'he' = 'en';
jest.mock('@/components/providers', () => ({ useLocale: () => ({ locale: mockLocale }) }));
describe('residual operator panel', () => {
  it.each([['en', 'Review remaining data'], ['ru', 'Проверить оставшиеся данные'], ['he', 'בדיקת מידע שנותר']] as const)('starts closed and unselected in %s', (locale, copy) => {
    mockLocale = locale;
    const html = renderToStaticMarkup(<ResidualErasurePanel jobId="job" actorId="actor" />);
    expect(html).toContain(copy); expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('checked=""'); expect(html).not.toContain('<textarea');
    expect(html).toContain(locale === 'he' ? 'dir="rtl"' : 'dir="ltr"');
  });
  it('converts textarea UTF-16 selection to Unicode code-point ranges without splitting emoji', () => {
    expect(codePointRange('A😀בC', 1, 4)).toEqual({ start: 1, end: 3 });
    expect(appendRange([{ start: 0, end: 1 }], { start: 1, end: 3 })).toEqual([{ start: 0, end: 1 }, { start: 1, end: 3 }]);
    expect(appendRange([{ start: 0, end: 2 }], { start: 1, end: 3 })).toEqual([{ start: 0, end: 2 }]);
  });
});

describe('residual review eligibility', () => {
  it('allows the shared portal informational constraint while retaining all blockers', () => {
    expect(blocksResidualReview('portal_subject/v1', 'shared_global_identity_preserved')).toBe(false);
    expect(blocksResidualReview('portal_subject/v1', 'protected_reference')).toBe(true);
    expect(blocksResidualReview('portal_subject/v1', 'unknown_future_reason')).toBe(true);
    expect(blocksResidualReview('staff_contact/v1', 'shared_global_identity_preserved')).toBe(true);
    expect(blocksResidualReview('portal_subject/v1', null)).toBe(false);
  });
});

describe('residual operator panel: explicit confirmation, honest recovery, no write while reading', () => {
  const t = residualCopy.en;
  const jobId = '10000000-0000-4000-8000-000000000001';
  const fileId = '20000000-0000-4000-8000-000000000002';
  const recordId = '30000000-0000-4000-8000-000000000003';
  const base = `/api/compliance/erasure/${jobId}/residual`;
  const storageKey = `pii-residual:actor-1:${jobId}`;
  const preview = { operationId: 'op-1', state: 'preview', previewDigest: 'f'.repeat(64), expiresAt: '2030-01-01T00:00:00.000Z', results: [{ id: fileId, store: 'attachments', state: 'selected' }] };
  const done = { ...preview, state: 'completed_with_exceptions', results: [{ id: fileId, store: 'attachments', state: 'deleted' }] };
  const originalFetch = global.fetch;
  const originalStorage = (global as { sessionStorage?: Storage }).sessionStorage;
  let store: Map<string, string>;
  let calls: Array<{ method: string; path: string; body?: unknown }>;
  let answer: (method: string, path: string) => Response | Promise<Response>;

  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  beforeEach(() => {
    mockLocale = 'en';
    store = new Map();
    calls = [];
    answer = () => json({});
    (global as { sessionStorage?: unknown }).sessionStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    };
    global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).slice(base.length + 1);
      const method = init?.method ?? 'GET';
      calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return Promise.resolve(answer(method, path));
    }) as never;
  });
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
    jest.spyOn(React, 'useEffect').mockImplementation(((effect: () => void, dependencies?: unknown[]) => {
      const i = ei++;
      if (!deps[i] || dependencies?.some((value, index) => !Object.is(value, deps[i]![index]))) { deps[i] = [...(dependencies ?? [])]; effects.push(effect); }
    }) as never);
    function render() {
      si = ri = ei = 0; effects = [];
      const tree = (ResidualErasurePanel as unknown as (props: unknown) => unknown)({ jobId, actorId: 'actor-1' });
      effects.forEach((effect) => effect());
      return tree;
    }
    function nodes(tree: any): any[] { return !tree?.props ? [] : [tree, ...[tree.props.children].flat(Infinity).flatMap(nodes)]; }
    const text = (node: any): string => nodes(node).map((n) => (typeof n.props.children === 'string' ? n.props.children : '')).join('');
    const has = (label: string) => nodes(render()).some((n) => n.props.onClick && n.props.children === label);
    function press(label: string) {
      const node = nodes(render()).find((n) => n.props.onClick && n.props.children === label);
      if (!node) throw new Error(`Missing button ${label}`);
      return node.props.onClick();
    }
    const enabled = (label: string) => nodes(render()).find((n) => n.props.onClick && n.props.children === label)?.props.disabled === false;
    function control(label: string) {
      const node = nodes(render()).find((n) => n.type === 'label' && nodes(n).some((m) => m.props.children === label || (Array.isArray(m.props.children) && m.props.children.includes(label))));
      const found = node && nodes(node).find((n) => n.type === 'input' || n.type === 'select');
      if (!found) throw new Error(`Missing control ${label}`);
      return found.props;
    }
    function select(index: number) { return nodes(render()).filter((n) => n.type === 'select')[index].props; }
    async function settle() { for (let i = 0; i < 40; i++) await Promise.resolve(); return render(); }
    return { render, nodes, has, press, enabled, control, select, settle, text, html: () => renderToStaticMarkup(render() as never) };
  }
  async function openFileReview(h: ReturnType<typeof harness>) {
    h.render();
    h.press(t.open);
    h.press(t.files);
    h.control(t.id).onChange({ target: { value: fileId } });
    h.control(t.subject).onChange({ target: { checked: true } });
    h.control(t.evidence).onChange({ target: { checked: true } });
    await h.settle();
  }

  it('previewing changes nothing and confirmation needs the final acknowledgement and one explicit click', async () => {
    answer = (method, path) => (path === 'files/preview' ? json(preview) : json(done));
    const h = harness();
    await openFileReview(h);
    h.press(t.preview);
    await h.settle();

    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual(['POST files/preview']);
    expect(calls[0]!.body).toMatchObject({ kind: 'local_files/v2', files: [{ store: 'crm_activity_attachments', id: fileId, subjectConfirmed: true, notEvidence: true }] });
    expect(h.has(t.confirm)).toBe(true);
    expect(h.enabled(t.confirm)).toBe(false);
    h.press(t.confirm);
    await h.settle();
    expect(calls).toHaveLength(1);

    h.control(t.finalAck).onChange({ target: { checked: true } });
    expect(h.enabled(t.confirm)).toBe(true);
    h.press(t.confirm);
    await h.settle();
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual(['POST files/preview', 'POST files/operations/op-1/confirm']);
    expect(calls[1]!.body).toEqual({ previewDigest: preview.previewDigest });
    expect(h.html()).toContain(t.done);
  });

  it('a lost confirmation response is shown as unknown, withdraws the confirm controls and is only ever read, never repeated', async () => {
    let lost = true;
    answer = (method, path) => {
      if (path === 'files/preview') return json(preview);
      if (method === 'POST' && lost) { lost = false; return Promise.reject(new Error('response lost')) as never; }
      return json(done);
    };
    const h = harness();
    await openFileReview(h);
    h.press(t.preview);
    await h.settle();
    h.control(t.finalAck).onChange({ target: { checked: true } });
    h.press(t.confirm);
    await h.settle();

    expect(h.html()).toContain(t.unknown);
    expect(h.has(t.confirm)).toBe(false);
    expect(h.nodes(h.render()).some((n) => n.type === 'label' && h.text(n).includes(t.finalAck))).toBe(false);
    expect(h.has(t.reset)).toBe(false);
    const saved = JSON.parse(store.get(storageKey)!);
    expect(saved).toMatchObject({ operationId: 'op-1', confirmAttempted: true });
    expect(JSON.stringify(saved)).not.toContain('previewDigest');

    h.press(t.refresh);
    await h.settle();
    expect(calls.filter((call) => call.method === 'POST' && call.path.endsWith('/confirm'))).toHaveLength(1);
    expect(calls.at(-1)).toMatchObject({ method: 'GET', path: 'files/operations/op-1' });
    expect(h.html()).toContain(t.done);
    expect(store.has(storageKey)).toBe(false);
  });

  it('reloading after an uncertain confirmation restores the unknown state and reading it sends no write', async () => {
    store.set(storageKey, JSON.stringify({ actorId: 'actor-1', jobId, mode: 'files', operationId: 'op-1', confirmAttempted: true, selection: { idempotencyKey: 'key-1', files: [{ store: 'attachments', id: fileId, subjectConfirmed: true, notEvidence: true }] } }));
    answer = () => json(done);
    const h = harness();
    h.render();
    h.press(t.open);
    await h.settle();

    expect(h.html()).toContain(t.unknown);
    expect(h.has(t.confirm)).toBe(false);
    h.press(t.refresh);
    await h.settle();
    expect(calls).toEqual([{ method: 'GET', path: 'files/operations/op-1', body: undefined }]);
    expect(h.html()).toContain(t.done);
  });

  it('a pending-files receipt says only the selected files stay unavailable; reading it never retries, retry is a separate explicit write', async () => {
    store.set(storageKey, JSON.stringify({ actorId: 'actor-1', jobId, mode: 'files', operationId: 'op-1', confirmAttempted: true, selection: { idempotencyKey: 'key-1', files: [{ store: 'attachments', id: fileId, subjectConfirmed: true, notEvidence: true }] } }));
    answer = (method) => json(method === 'GET' ? { ...preview, state: 'files_pending' } : done);
    const h = harness();
    h.render();
    h.press(t.open);
    await h.settle();
    h.press(t.refresh);
    await h.settle();
    h.press(t.refresh);
    await h.settle();

    expect(h.html()).toContain(t.pendingHelp);
    expect(h.has(t.retry)).toBe(true);
    expect(calls.every((call) => call.method === 'GET')).toBe(true);
    h.press(t.retry);
    await h.settle();
    expect(calls.filter((call) => call.method === 'POST').map((call) => call.path)).toEqual(['operations/op-1/retry-files']);
  });

  it('an empty page, a failed load and a denied load are three different messages, and a cursor never crosses to another list', async () => {
    const h = harness();
    h.render();
    h.press(t.open);
    answer = () => json({ items: [{ id: recordId }], nextCursor: recordId });
    h.press(t.candidates);
    await h.settle();
    expect(h.has(t.more)).toBe(true);
    h.control(t.id).onChange({ target: { value: recordId } });
    answer = () => json({ items: [{ id: fileId }], nextCursor: null });
    h.press(t.more);
    await h.settle();
    expect(calls.at(-1)).toMatchObject({ path: `candidates/crm_activities?cursor=${recordId}` });
    expect(h.control(t.id).value).toBe('');
    expect(h.has(t.more)).toBe(false);
    answer = () => json({ items: [{ id: recordId }], nextCursor: recordId });
    h.press(t.candidates);
    await h.settle();
    expect(h.has(t.more)).toBe(true);

    h.press(t.files);
    await h.settle();
    expect(h.has(t.more)).toBe(false);
    expect(h.html()).not.toContain(recordId);
    answer = () => json({ items: [], nextCursor: null });
    h.press(t.candidates);
    await h.settle();
    expect(calls.at(-1)).toMatchObject({ method: 'GET', path: 'files/candidates/crm_activity_attachments' });
    expect(h.html()).toContain(t.empty);
    expect(h.html()).not.toContain('role="alert"');

    answer = () => json({}, 502);
    h.press(t.candidates);
    await h.settle();
    expect(h.html()).toContain(t.pageFailed);
    expect(h.html()).not.toContain(t.empty);

    answer = () => json({}, 403);
    h.press(t.candidates);
    await h.settle();
    expect(h.html()).toContain(t.denied);
    expect(h.html()).not.toContain(t.pageFailed);
    expect(calls.every((call) => call.method === 'GET')).toBe(true);
  });

  it('never writes the original text into browser storage, only a pointer to the operation', async () => {
    const secret = 'PRIVATE-ORIGINAL-TEXT';
    answer = (method, path) => {
      if (path === 'review') return json({ fields: [{ field: 'bodyText', value: secret, sourceDigest: 'a'.repeat(64) }], sourceDigest: 'a'.repeat(64) });
      if (path === 'preview') return json({ ...preview, changes: [{ id: recordId, fields: [{ field: 'bodyText', maskedValue: '[Erased]' }] }] });
      return json({ ...done, results: [] });
    };
    const h = harness();
    h.render();
    h.press(t.open);
    h.control(t.id).onChange({ target: { value: recordId } });
    await h.settle();
    h.press(t.review);
    await h.settle();
    expect(h.nodes(h.render()).some((n) => n.type === 'textarea' && n.props.value === secret)).toBe(true);
    h.select(2).onChange({ target: { value: 'whole' } });
    h.control(t.subject).onChange({ target: { checked: true } });
    h.control(t.evidence).onChange({ target: { checked: true } });
    h.press(t.preview);
    await h.settle();
    expect(store.size).toBeGreaterThan(0);
    for (const value of store.values()) expect(value).not.toContain(secret);
    h.control(t.finalAck).onChange({ target: { checked: true } });
    h.press(t.confirm);
    await h.settle();
    for (const value of store.values()) expect(value).not.toContain(secret);
    expect(h.html()).not.toContain(secret);
  });

  it.each(['review', 'preview'] as const)('losing permission while the original text is on screen removes the text and every confirm control (detected by %s)', async (detectedBy) => {
    let allowed = true;
    answer = (method, path) => {
      if (path === 'review' && allowed) return json({ fields: [{ field: 'bodyText', value: 'PRIVATE-ORIGINAL-TEXT', sourceDigest: 'a'.repeat(64) }], sourceDigest: 'a'.repeat(64) });
      return allowed ? json({}) : json({}, 403);
    };
    const h = harness();
    h.render();
    h.press(t.open);
    h.control(t.id).onChange({ target: { value: recordId } });
    await h.settle();
    h.press(t.review);
    await h.settle();
    expect(h.nodes(h.render()).filter((n) => n.type === 'textarea').map((n) => n.props.value)).toEqual(['PRIVATE-ORIGINAL-TEXT']);
    h.select(2).onChange({ target: { value: 'whole' } });
    h.control(t.subject).onChange({ target: { checked: true } });
    h.control(t.evidence).onChange({ target: { checked: true } });
    expect(h.enabled(t.preview)).toBe(true);

    allowed = false;
    h.press(detectedBy === 'review' ? t.review : t.preview);
    await h.settle();
    expect(h.html()).toContain(t.denied);
    expect(h.nodes(h.render()).filter((n) => n.type === 'textarea')).toHaveLength(0);
    expect(h.html()).not.toContain('PRIVATE-ORIGINAL-TEXT');
    expect(h.has(t.confirm)).toBe(false);
    expect(h.has(t.preview)).toBe(false);
  });
});
