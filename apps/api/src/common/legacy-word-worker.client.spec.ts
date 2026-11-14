import { RemoteLegacyWordParser } from './legacy-word-worker.client';
import { performance } from 'node:perf_hooks';
import { EventEmitter } from 'node:events';

const token = 'word-worker-test-token-0000000000000000';
const payload = {
  ok: true,
  text: 'SKU: AB-12\n',
  coverage: 'unknown',
  segments: [
    { start: 0, end: 10, kind: 'literal' },
    { start: 10, end: 11, kind: 'scaffold' },
  ],
};
const response = (body: unknown = payload, status = 200) =>
  new Response(JSON.stringify(body), { status });

/**
 * The client watches its budget on two clocks: performance.now() and a setTimeout
 * that aborts the request. Both are held still so a busy machine cannot spend a
 * small budget during a test. Nothing else is faked: response bodies stay real.
 */
function holdClocks() {
  let now = 1_000;
  const clock = jest.spyOn(performance, 'now').mockImplementation(() => now);
  jest.useFakeTimers({
    doNotFake: [
      'Date',
      'hrtime',
      'nextTick',
      'performance',
      'queueMicrotask',
      'setImmediate',
      'clearImmediate',
      'setInterval',
      'clearInterval',
    ],
  });
  return {
    advanceClock(ms: number) {
      now += ms;
    },
    fireTimers(ms: number) {
      jest.advanceTimersByTime(ms);
    },
    restore() {
      jest.useRealTimers();
      clock.mockRestore();
    },
  };
}

describe('RemoteLegacyWordParser byte boundary', () => {
  it('sends bytes only with the existing token, finite budget and no redirects', async () => {
    const clocks = holdClocks();
    const fetchImpl = jest.fn().mockResolvedValue(response());
    const parser = new RemoteLegacyWordParser({
      url: 'http://pdf-worker:3003',
      token,
      fetchImpl,
    });
    try {
      await expect(
        parser.getText(Buffer.from('doc'), { remainingBudgetMs: 250.9 }),
      ).resolves.toEqual({
        text: 'SKU: AB-12\n',
        coverage: 'unknown',
        segments: payload.segments,
      });
    } finally {
      clocks.restore();
    }
    expect(fetchImpl).toHaveBeenCalledWith(
      'http://pdf-worker:3003/v1/word/parse',
      expect.objectContaining({
        body: new Uint8Array(Buffer.from('doc')),
        redirect: 'error',
        method: 'POST',
        headers: expect.objectContaining({
          'Content-Type': 'application/msword',
          Authorization: `Bearer ${token}`,
          'X-Word-Budget-Ms': '250',
        }),
      }),
    );
  });
  it('fails closed before network for missing config, abort, invalid budget or oversized bytes', async () => {
    const fetchImpl = jest.fn();
    const absent = new RemoteLegacyWordParser({
      url: '',
      token: '',
      fetchImpl,
    });
    await expect(absent.getText(Buffer.from('doc'))).rejects.toMatchObject({
      code: 'WORD_SANDBOX_UNAVAILABLE',
    });
    const parser = new RemoteLegacyWordParser({
      url: 'http://pdf-worker:3003',
      token,
      fetchImpl,
    });
    for (const budget of [0, -1, NaN, Infinity])
      await expect(
        parser.getText(Buffer.from('doc'), { remainingBudgetMs: budget }),
      ).rejects.toMatchObject({ code: 'WORD_RESOURCE_LIMIT_EXCEEDED' });
    await expect(
      parser.getText(Buffer.alloc(25 * 1024 * 1024 + 1)),
    ).rejects.toMatchObject({ code: 'WORD_RESOURCE_LIMIT_EXCEEDED' });
    await expect(
      parser.getText(Buffer.from('doc'), { signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({ code: 'WORD_RESOURCE_LIMIT_EXCEEDED' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it.each([
    { ...payload, coverage: 'complete' },
    { ...payload, extra: 'untrusted' },
    { ...payload, text: 'x'.repeat(2_000_001) },
    { ...payload, segments: [{ start: 0, end: 12, kind: 'literal' }] },
    { ...payload, segments: [{ start: 0, end: 11, kind: 'literal', page: 1 }] },
    { ...payload, segments: [] },
    { ...payload, segments: [{ start: 0, end: 11, kind: 'formula' }] },
  ])('discards malformed success shapes', async (body) => {
    const parser = new RemoteLegacyWordParser({
      url: 'http://pdf-worker:3003',
      token,
      fetchImpl: jest.fn().mockResolvedValue(response(body)),
    });
    await expect(parser.getText(Buffer.from('doc'))).rejects.toMatchObject({
      code: 'WORD_SANDBOX_UNAVAILABLE',
    });
  });
  it.each([
    ['a token shorter than 32 characters', 'http://pdf-worker:3003', 'short'],
    ['a non-HTTP url', 'ftp://pdf-worker:3003', token],
    ['a url with credentials', 'http://user:pass@pdf-worker:3003', token],
    ['a url with a query', 'http://pdf-worker:3003?x=1', token],
    ['a url with a fragment', 'http://pdf-worker:3003#x', token],
    ['a malformed url', 'not a url', token],
  ])(
    'treats %s as no worker and never calls out',
    async (_label, url, workerToken) => {
      const fetchImpl = jest.fn();
      const parser = new RemoteLegacyWordParser({
        url,
        token: workerToken,
        fetchImpl,
      });

      await expect(parser.getText(Buffer.from('doc'))).rejects.toMatchObject({
        code: 'WORD_SANDBOX_UNAVAILABLE',
      });
      expect(fetchImpl).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['no budget given', undefined, '135000'],
    ['a budget above the cap', 999_999, '180000'],
    ['a budget of 1.9 ms', 1.9, '1'],
  ])(
    'sends the worker its time budget when %s',
    async (_label, budget, header) => {
      const clocks = holdClocks();
      const fetchImpl = jest.fn().mockResolvedValue(response());
      const parser = new RemoteLegacyWordParser({
        url: 'http://pdf-worker:3003/',
        token,
        fetchImpl,
      });

      try {
        await expect(
          parser.getText(Buffer.from('doc'), { remainingBudgetMs: budget }),
        ).resolves.toMatchObject({ text: payload.text });
      } finally {
        clocks.restore();
      }

      expect(fetchImpl.mock.calls[0][0]).toBe(
        'http://pdf-worker:3003/v1/word/parse',
      );
      expect(fetchImpl.mock.calls[0][1].headers['X-Word-Budget-Ms']).toBe(
        header,
      );
    },
  );

  describe('an exhausted budget is WORD_RESOURCE_LIMIT_EXCEEDED, however small', () => {
    const exceeded = { code: 'WORD_RESOURCE_LIMIT_EXCEEDED' };

    function parserWith(fetchImpl: jest.Mock) {
      return new RemoteLegacyWordParser({
        url: 'http://pdf-worker:3003',
        token,
        fetchImpl,
      });
    }

    it('when the clock passes the deadline before the request starts', async () => {
      const fetchImpl = jest.fn().mockResolvedValue(response());
      const clock = jest
        .spyOn(performance, 'now')
        .mockReturnValueOnce(1_000)
        .mockReturnValue(1_002);
      try {
        await expect(
          parserWith(fetchImpl).getText(Buffer.from('doc'), { remainingBudgetMs: 1.9 }),
        ).rejects.toMatchObject(exceeded);
      } finally {
        clock.mockRestore();
      }
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('when the clock passes the deadline while the worker answers', async () => {
      const clocks = holdClocks();
      const fetchImpl = jest.fn().mockImplementation(async () => {
        clocks.advanceClock(1);
        return response();
      });
      try {
        await expect(
          parserWith(fetchImpl).getText(Buffer.from('doc'), { remainingBudgetMs: 1.9 }),
        ).rejects.toMatchObject(exceeded);
      } finally {
        clocks.restore();
      }
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    it('when the budget timer fires during the request, and it aborts that request', async () => {
      const clocks = holdClocks();
      let signal: AbortSignal | undefined;
      const fetchImpl = jest.fn().mockImplementation(
        (_url: string, init: { signal: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            signal = init.signal;
            init.signal.addEventListener('abort', () => reject(new Error('aborted')));
          }),
      );
      try {
        const pending = parserWith(fetchImpl).getText(Buffer.from('doc'), {
          remainingBudgetMs: 1.9,
        });
        await Promise.resolve();
        expect(signal?.aborted).toBe(false);
        clocks.fireTimers(1);
        expect(signal?.aborted).toBe(true);
        await expect(pending).rejects.toMatchObject(exceeded);
      } finally {
        clocks.restore();
      }
    });

    it('does not spend the budget before the deadline: one tick short still answers', async () => {
      const clocks = holdClocks();
      const fetchImpl = jest.fn().mockImplementation(async () => {
        clocks.advanceClock(0.5);
        return response();
      });
      try {
        await expect(
          parserWith(fetchImpl).getText(Buffer.from('doc'), { remainingBudgetMs: 1.9 }),
        ).resolves.toMatchObject({ text: payload.text });
      } finally {
        clocks.restore();
      }
    });
  });

  it('rejects an empty document before calling the worker', async () => {
    const fetchImpl = jest.fn();
    const parser = new RemoteLegacyWordParser({
      url: 'http://pdf-worker:3003',
      token,
      fetchImpl,
    });

    await expect(parser.getText(Buffer.alloc(0))).rejects.toMatchObject({
      code: 'WORD_INVALID',
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    [
      'a success body behind a failing HTTP status',
      { status: 500, body: payload },
    ],
    [
      'a failure code the status does not match',
      { status: 503, body: { ok: false, code: 'WORD_UNSUPPORTED' } },
    ],
    ['a body that is not an object', { status: 200, body: [payload] }],
    ['a worker error without a body', { status: 503, body: null }],
  ])(
    'reports the worker as unavailable for %s',
    async (_label, { status, body }) => {
      const parser = new RemoteLegacyWordParser({
        url: 'http://pdf-worker:3003',
        token,
        fetchImpl: jest.fn().mockResolvedValue(response(body, status)),
      });

      await expect(parser.getText(Buffer.from('doc'))).rejects.toMatchObject({
        code: 'WORD_SANDBOX_UNAVAILABLE',
      });
    },
  );

  it('exposes only finite failure codes and fixed safe messages', async () => {
    for (const code of [
      'WORD_UNSUPPORTED',
      'UNAUTHORIZED',
      'raw secret stderr',
    ]) {
      const parser = new RemoteLegacyWordParser({
        url: 'http://pdf-worker:3003',
        token,
        fetchImpl: jest
          .fn()
          .mockResolvedValue(
            response({ ok: false, code, message: 'SECRET USER TEXT' }, 422),
          ),
      });
      try {
        await parser.getText(Buffer.from('doc'));
        throw new Error('unexpected success');
      } catch (error) {
        expect(error).toMatchObject({
          code: code === 'WORD_UNSUPPORTED' ? code : 'WORD_SANDBOX_UNAVAILABLE',
        });
        expect((error as Error).message).not.toMatch(/SECRET|stderr/);
      }
    }
  });
  it('bounds response streaming and rejects invalid UTF-8', async () => {
    for (const body of [
      Buffer.alloc(16 * 1024 * 1024 + 1),
      Buffer.from([0xed, 0xa0, 0xbd]),
    ]) {
      const parser = new RemoteLegacyWordParser({
        url: 'http://pdf-worker:3003',
        token,
        fetchImpl: jest.fn().mockResolvedValue(new Response(body)),
      });
      await expect(parser.getText(Buffer.from('doc'))).rejects.toMatchObject({
        code: 'WORD_SANDBOX_UNAVAILABLE',
      });
    }
  });
  it('cancels stalled streaming and rejects a late fetch result without text', async () => {
    const controller = new AbortController();
    const cancel = jest.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode('{'));
      },
      cancel,
    });
    const parser = new RemoteLegacyWordParser({
      url: 'http://pdf-worker:3003',
      token,
      fetchImpl: jest.fn().mockResolvedValue(new Response(stream)),
    });
    const pending = parser.getText(Buffer.from('doc'), {
      signal: controller.signal,
    });
    await new Promise((resolve) => setImmediate(resolve));
    controller.abort();
    await expect(pending).rejects.toMatchObject({
      code: 'WORD_RESOURCE_LIMIT_EXCEEDED',
    });
    expect(cancel).toHaveBeenCalled();
    const late = new AbortController();
    const lateParser = new RemoteLegacyWordParser({
      url: 'http://pdf-worker:3003',
      token,
      fetchImpl: jest.fn().mockImplementation(() => {
        late.abort();
        return Promise.resolve(response());
      }),
    });
    await expect(
      lateParser.getText(Buffer.from('doc'), { signal: late.signal }),
    ).rejects.toMatchObject({ code: 'WORD_RESOURCE_LIMIT_EXCEEDED' });
  });

  it('discards a response whose synchronous shape validation finishes after the deadline', async () => {
    const clock = jest
      .spyOn(performance, 'now')
      .mockReturnValueOnce(0)
      .mockReturnValueOnce(1)
      .mockReturnValueOnce(2)
      .mockReturnValue(6);
    try {
      const parser = new RemoteLegacyWordParser({
        url: 'http://pdf-worker:3003',
        token,
        fetchImpl: jest.fn().mockResolvedValue(response()),
      });
      await expect(
        parser.getText(Buffer.from('doc'), { remainingBudgetMs: 5 }),
      ).rejects.toMatchObject({ code: 'WORD_RESOURCE_LIMIT_EXCEEDED' });
    } finally {
      clock.mockRestore();
    }
  });
});

describe('shared worker Word admission — controlled HTTP/process boundary, not actual image proof', () => {
  const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
  const requests: Array<{ request: any; response: any }> = [];
  let dispatch: (request: any, response: any) => void;
  let parseWord: jest.Mock;
  let originalToken: string | undefined;
  let restoreUid: (() => void) | undefined;
  const platformDescriptor = Object.getOwnPropertyDescriptor(
    process,
    'platform',
  )!;

  beforeEach(async () => {
    originalToken = process.env.SUPPLIER_PDF_WORKER_TOKEN;
    process.env.SUPPLIER_PDF_WORKER_TOKEN = token;
    Object.defineProperty(process, 'platform', {
      ...platformDescriptor,
      value: 'linux',
    });
    if (process.getuid)
      restoreUid = jest
        .spyOn(process, 'getuid')
        .mockReturnValue(10001).mockRestore;
    parseWord = jest.fn().mockResolvedValue({
      text: payload.text,
      coverage: 'unknown',
      segments: payload.segments,
    });
    jest.doMock('node:fs/promises', () => ({
      readFile: jest.fn((path: string) =>
        Promise.resolve(
          path.endsWith('memory.max')
            ? '536870912'
            : path.endsWith('memory.swap.max')
              ? '0'
              : path.endsWith('pids.max')
                ? '32'
                : path.endsWith('status')
                  ? 'NoNewPrivs:\t1\nCapEff:\t0000000000000000\n'
                  : '1 0 0:1 / / ro - overlay overlay ro',
        ),
      ),
    }));
    jest.doMock('node:http', () => ({
      createServer: jest.fn((handler) => {
        dispatch = handler;
        return { listen: jest.fn() };
      }),
    }));
    jest.doMock('../procurement/supplier-document-extraction.service', () => ({
      SupplierDocumentExtractionService: jest.fn().mockImplementation(() => ({
        validateEvidence: jest.fn().mockResolvedValue({ pageCount: 1 }),
        extractNative: jest
          .fn()
          .mockResolvedValue({ status: 'ok', text: 'PDF text' }),
      })),
    }));
    jest.doMock('./legacy-word-native', () => ({
      ...jest.requireActual('./legacy-word-native'),
      parseLegacyWord: parseWord,
    }));
    jest.isolateModules(() => {
      require('../procurement/supplier-pdf-worker.main');
    });
    await tick();
  });

  afterEach(async () => {
    for (const pair of requests)
      if (!pair.response.writableEnded) pair.response.emit('close');
    await tick();
    requests.length = 0;
    for (const name of [
      'node:fs/promises',
      'node:http',
      '../procurement/supplier-document-extraction.service',
      './legacy-word-native',
    ])
      jest.dontMock(name);
    restoreUid?.();
    restoreUid = undefined;
    jest.restoreAllMocks();
    Object.defineProperty(process, 'platform', platformDescriptor);
    if (originalToken === undefined)
      delete process.env.SUPPLIER_PDF_WORKER_TOKEN;
    else process.env.SUPPLIER_PDF_WORKER_TOKEN = originalToken;
  });

  async function admit(word = true, budget = '1000') {
    const request = Object.assign(new EventEmitter(), {
      method: 'POST',
      url: word ? '/v1/word/parse' : '/v1/pdf/parse?mode=text',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': word ? 'application/msword' : 'application/pdf',
        [word ? 'x-word-budget-ms' : 'x-pdf-budget-ms']: budget,
      },
      complete: false,
      destroyed: false,
      pause: jest.fn(),
      destroy: jest.fn(),
    });
    const response = Object.assign(new EventEmitter(), {
      writableEnded: false,
      headersSent: false,
      status: 0,
      body: undefined as any,
      writeHead(status: number) {
        response.status = status;
        response.headersSent = true;
      },
      end(body: string) {
        response.body = JSON.parse(body);
        response.writableEnded = true;
        setImmediate(() => response.emit('finish'));
      },
      destroy: jest.fn(),
    });
    const pair = { request, response };
    requests.push(pair);
    dispatch(request, response);
    await tick();
    return pair;
  }
  function finish(pair: { request: any }, bytes = Buffer.from('doc')) {
    pair.request.emit('data', bytes);
    pair.request.complete = true;
    pair.request.emit('end');
  }

  it('receives an admitted queued Word body immediately while conversion stays serialized behind PDF', async () => {
    const pdf = await admit(false);
    const word = await admit();
    expect(word.request.listenerCount('data')).toBe(1);
    finish(word, Buffer.alloc(128 * 1024, 65));
    await tick();
    expect(parseWord).not.toHaveBeenCalled();
    finish(pdf);
    await tick();
    expect(pdf.response.status).toBe(200);
    expect(word.response.status).toBe(200);
    expect(parseWord).toHaveBeenCalledTimes(1);
  });

  it('admits only four body receivers and starts no body collection for a fifth', async () => {
    const admitted = [];
    for (let index = 0; index < 4; index += 1) admitted.push(await admit());
    expect(
      admitted.every((pair) => pair.request.listenerCount('data') === 1),
    ).toBe(true);
    const refused = await admit();
    expect(refused.response.status).toBe(503);
    expect(refused.request.listenerCount('data')).toBe(0);
    for (const pair of admitted) finish(pair);
    await tick();
    expect(admitted.every((pair) => pair.response.status === 200)).toBe(true);
    expect(parseWord).toHaveBeenCalledTimes(4);
  });

  it.each(['error', 'overflow', 'disconnect', 'deadline'])(
    'releases a queued %s body without late conversion or an unhandled receive rejection',
    async (failure) => {
      const active = await admit();
      const queued = await admit(true, failure === 'deadline' ? '10' : '1000');
      if (failure === 'error')
        queued.request.emit('error', new Error('controlled receive failure'));
      if (failure === 'overflow')
        queued.request.emit('data', Buffer.alloc(25 * 1024 * 1024 + 1));
      if (failure === 'disconnect') queued.response.emit('close');
      if (failure === 'deadline')
        await new Promise((resolve) => setTimeout(resolve, 30));
      await tick();
      expect(queued.response.writableEnded).toBe(true);
      expect(queued.response.status).toBe(422);
      expect(queued.request.listenerCount('data')).toBe(0);
      const successors = [];
      for (let index = 0; index < 3; index += 1) successors.push(await admit());
      expect(
        successors.every((pair) => pair.request.listenerCount('data') === 1),
      ).toBe(true);
      expect(parseWord).not.toHaveBeenCalled();
      finish(active);
      for (const pair of successors) finish(pair);
      await tick();
      expect(successors.every((pair) => pair.response.status === 200)).toBe(
        true,
      );
      expect(parseWord).toHaveBeenCalledTimes(4);
    },
  );
});
