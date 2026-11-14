import { dict } from '@/lib/i18n';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  getOrCreateStableOperationKey,
  localizedServerMessage,
  QuotationRecoveryActions,
  recoveryControls,
  safeOperationStorage,
  submitQuotationRows,
  withSavingState,
} from './quotation-lines-grid';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: jest.fn() }),
}));

function response(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const command = {
  revisionId: 'revision-2',
  revisionNo: 2,
  baseSnapshotHash: 'a'.repeat(64),
  rows: [{ type: 'product' as const, requestedText: 'Insert', quantity: 1, uom: 'pcs' }],
};

describe('quotation grid save interaction controller', () => {
  it('keeps draft/key after 5xx and retries with the same persisted Idempotency-Key', async () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
      removeItem: (key: string) => void values.delete(key),
    };
    const keyRef = { current: null as string | null };
    const fetcher = jest
      .fn<Promise<Response>, Parameters<typeof fetch>>()
      .mockResolvedValueOnce(response(503, { code: 'TEMPORARY', message: 'Temporary' }))
      .mockResolvedValueOnce(response(200, { currentRevision: { layoutRows: [] } }));
    const rowsBefore = structuredClone(command.rows);

    const firstKey = getOrCreateStableOperationKey(storage, 'operation', keyRef, () => 'stable-key');
    const first = await submitQuotationRows(fetcher, 'quotation-1', firstKey, command);
    const controls = recoveryControls(true, false);

    expect(first).toMatchObject({ kind: 'response', status: 503, ok: false });
    expect(controls).toEqual({ canCancel: false, showExportAndReload: true, canSave: true });
    expect(values.get('operation')).toBe('stable-key');
    expect(command.rows).toEqual(rowsBefore);

    const retryKey = getOrCreateStableOperationKey(storage, 'operation', keyRef, () => 'different-key');
    const retry = await submitQuotationRows(fetcher, 'quotation-1', retryKey, command);

    expect(retry).toMatchObject({ kind: 'response', status: 200, ok: true });
    expect(retryKey).toBe(firstKey);
    for (const call of fetcher.mock.calls) {
      expect(new Headers(call[1]?.headers).get('Idempotency-Key')).toBe('stable-key');
    }
  });

  it('classifies stale 409 without mutating rows and exposes export/reload recovery', async () => {
    const fetcher = jest.fn<Promise<Response>, Parameters<typeof fetch>>().mockResolvedValue(
      response(409, { code: 'STALE_QUOTATION_REVISION', message: 'Backend English stale message' }),
    );
    const rowsBefore = structuredClone(command.rows);

    const result = await submitQuotationRows(fetcher, 'quotation-1', 'stale-key', command);

    expect(result).toMatchObject({
      kind: 'response',
      status: 409,
      payload: { code: 'STALE_QUOTATION_REVISION' },
    });
    expect(command.rows).toEqual(rowsBefore);
    expect(recoveryControls(false, true)).toEqual({
      canCancel: true,
      showExportAndReload: true,
      canSave: false,
    });
  });

  it('maps known backend errors to localized copy instead of leaking English', () => {
    const ru = dict.ru.pages.quotationDetail.lineEditor;
    const he = dict.he.pages.quotationDetail.lineEditor;

    expect(localizedServerMessage(
      { code: 'QUOTATION_AWARDED_LINES_LOCKED', message: 'Awarded rows are locked' },
      422,
      'ru',
      ru,
    )).toBe(ru.awardedLocked);
    expect(localizedServerMessage(
      { code: 'QUOTATION_ROWS_INVALID', message: 'Rows invalid' },
      422,
      'he',
      he,
    )).toBe(he.invalidRows);
    expect(localizedServerMessage(null, 403, 'ru', ru)).toBe(ru.forbidden);
  });

  it('renders ambiguous recovery without a cancel action that could erase the key', () => {
    const copy = dict.en.pages.quotationDetail.lineEditor;
    const html = renderToStaticMarkup(
      <QuotationRecoveryActions
        copy={copy}
        saving={false}
        ambiguous
        staleConflict={false}
        validationMessage={null}
        onExport={jest.fn()}
        onReload={jest.fn()}
        onCancel={jest.fn()}
        onSave={jest.fn()}
      />,
    );

    expect(html).toContain(copy.exportUnsaved);
    expect(html).toContain(copy.reload);
    expect(html).toContain(copy.retrySave);
    expect(html).not.toContain(`>${copy.cancel}</button>`);
  });

  it('falls back to a stable in-memory key when the localStorage getter throws', async () => {
    const savingStates: boolean[] = [];
    const fetcher = jest.fn<Promise<Response>, Parameters<typeof fetch>>().mockResolvedValue(
      response(200, { currentRevision: { layoutRows: [] } }),
    );
    const keyRef = { current: null as string | null };

    const result = await withSavingState(
      (saving) => savingStates.push(saving),
      async () => {
        const storage = safeOperationStorage(() => {
          throw new DOMException('Blocked', 'SecurityError');
        });
        const key = getOrCreateStableOperationKey(storage, 'operation', keyRef, () => 'memory-key');
        return submitQuotationRows(fetcher, 'quotation-1', key, command);
      },
    );

    expect(result).toMatchObject({ kind: 'response', status: 200, ok: true });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get('Idempotency-Key')).toBe('memory-key');
    expect(savingStates).toEqual([true, false]);
    expect(keyRef.current).toBe('memory-key');
  });
});
