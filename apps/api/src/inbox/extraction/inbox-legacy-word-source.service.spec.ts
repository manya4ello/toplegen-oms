import { InboxLegacyWordSourceService } from './inbox-legacy-word-source.service';
import { RemoteLegacyWordParser } from '../../common/legacy-word-worker.client';
import { LegacyWordError, LEGACY_WORD_FAILURE_CODES } from '../../common/legacy-word-native';

describe('Inbox legacy Word byte-client adapter (worker double only)', () => {
  const bytes = Buffer.from('synthetic byte boundary; not a genuine DOC');
  it('preserves exact UTF16 literal/scaffold ranges with fixed method and unknown coverage', async () => {
    const text = '😀 АБ-12 שלום\n[pic]';
    const segments = [{ start: 0, end: 13, kind: 'literal' as const }, { start: 13, end: text.length, kind: 'scaffold' as const }];
    const getText = jest.fn().mockResolvedValue({ text, segments, coverage: 'unknown' });
    const signal = new AbortController().signal;
    const result = await new InboxLegacyWordSourceService({ getText } as unknown as RemoteLegacyWordParser)
      .extractNative('quote.DOC', 'application/msword', bytes, { remainingBudgetMs: 1234, signal });
    expect(result).toEqual({ status: 'succeeded', method: 'inbox-legacy-word-native-v1', version: '1', nativeCoverage: 'unknown', coverageReasons: [], text, segments });
    expect(getText).toHaveBeenCalledWith(bytes, { remainingBudgetMs: 1234, signal });
  });
  it.each(LEGACY_WORD_FAILURE_CODES)('refuses %s without partial text or raw worker error', async (code) => {
    const result = await new InboxLegacyWordSourceService({ getText: async () => { throw new LegacyWordError(code); } } as unknown as RemoteLegacyWordParser)
      .extractNative('quote.doc', 'application/msword', bytes);
    expect(result).toEqual({ status: 'needs_manual', method: 'inbox-legacy-word-native-v1', version: '1', nativeCoverage: 'unknown', coverageReasons: [], failureCode: code });
  });
  it.each([['quote.docx', 'application/msword'], ['quote.doc', 'text/plain']])('does not dispatch an unsupported envelope %s/%s', async (name, mime) => {
    const getText = jest.fn();
    expect(await new InboxLegacyWordSourceService({ getText } as unknown as RemoteLegacyWordParser).extractNative(name, mime, bytes)).toMatchObject({ status: 'needs_manual', failureCode: 'WORD_UNSUPPORTED' });
    expect(getText).not.toHaveBeenCalled();
  });
  it('fails closed for absent worker and sanitizes an unexpected client failure', async () => {
    expect(await new InboxLegacyWordSourceService(new RemoteLegacyWordParser({})).extractNative('quote.doc', 'application/msword', bytes)).toMatchObject({ status: 'needs_manual', failureCode: 'WORD_SANDBOX_UNAVAILABLE' });
    const result = await new InboxLegacyWordSourceService({ getText: async () => { throw new Error('/private/path secret'); } } as unknown as RemoteLegacyWordParser).extractNative('quote.doc', 'application/msword', bytes);
    expect(result).toMatchObject({ status: 'needs_manual', failureCode: 'WORD_SANDBOX_UNAVAILABLE' });
    expect(JSON.stringify(result)).not.toContain('secret');
  });
});
