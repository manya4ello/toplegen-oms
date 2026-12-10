/** @jest-environment jsdom */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { dict } from '@/lib/i18n';
import { installBrowserShims, jsonResponse } from '@/test-support/dom-shims.test';
import { PriceWaterfall } from './price-waterfall';
import { readSavedQuotation } from './quotation-lines-grid';

installBrowserShims();

const replace = jest.fn();
const refresh = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ replace, refresh }) }));
const copy = dict.en.pages.quotationDetail.priceWaterfall;
const savedHash = 'b'.repeat(64);
const baseCommand = {
  revisionId: 'quote-r1',
  revisionNo: 1,
  baseSnapshotHash: 'a'.repeat(64),
  rows: [
    { type: 'product' as const, lineId: 'first', requestedText: 'Fixture first', quantity: 2, uom: 'pcs' },
    { type: 'product' as const, lineId: 'second', requestedText: 'Fixture second', quantity: 3, uom: 'pcs' },
  ],
};

function editors(command: typeof baseCommand) {
  return <div>
    {['first', 'second'].map(lineId => <div key={lineId} data-testid={lineId}>
      <PriceWaterfall lineId={lineId} quotationId="fixture-quote" unitPrice="" rowsCommand={command}
        canOverride requiresExplicitPrice copy={copy} locale="en" />
    </div>)}
  </div>;
}

it.each([false, true])('reads the saved revision without resetting a sibling editor (uncertain save: %s)', async (uncertain) => {
  const user = userEvent.setup({ delay: null });
  const previousFetch = global.fetch;
  const requests: Array<{ key: string; body: unknown }> = [];
  global.fetch = jest.fn(async (_url, init) => {
    requests.push({
      key: (init?.headers as Record<string, string>)['Idempotency-Key']!,
      body: JSON.parse(String(init?.body)),
    });
    if (uncertain && requests.length === 1) throw new TypeError('Connection lost');
    return jsonResponse({ currentRevisionSnapshotHash: savedHash });
  }) as typeof fetch;
  window.history.replaceState(null, '', '/app/quotations/fixture-quote?tab=internal#pricing');
  const { rerender } = render(editors(baseCommand));
  const first = within(screen.getByTestId('first'));
  const second = within(screen.getByTestId('second'));

  try {
    for (const [editor, price, reason] of [
      [first, '120', 'Confirmed first unit price.'],
      [second, '45', 'Preserve this second-line note.'],
    ] as const) {
      await user.click(editor.getByRole('button', { name: copy.overridePrice }));
      await user.type(editor.getByRole('spinbutton', { name: copy.newPrice }), price);
      await user.type(editor.getByRole('textbox', { name: copy.reason }), reason);
    }
    if (uncertain) {
      await user.click(second.getByRole('button', { name: copy.apply }));
      await second.findByText(dict.en.pages.quotationDetail.lineEditor.ambiguousSave);
    }
    await user.click(first.getByRole('button', { name: copy.apply }));
    expect(replace).toHaveBeenCalledWith(
      `/app/quotations/fixture-quote?tab=internal&revision=${savedHash}#pricing`, { scroll: false },
    );
    expect(refresh).not.toHaveBeenCalled();
    rerender(editors({ ...baseCommand, baseSnapshotHash: savedHash }));
    expect((second.getByRole('spinbutton', { name: copy.newPrice }) as HTMLInputElement).value).toBe('45');
    expect((second.getByRole('textbox', { name: copy.reason }) as HTMLInputElement).value).toBe('Preserve this second-line note.');

    if (uncertain) {
      await user.click(second.getByRole('button', { name: copy.apply }));
      expect(requests).toHaveLength(3);
      expect(requests[2]).toEqual(requests[0]);
      expect(requests[2]?.body).toMatchObject({ baseSnapshotHash: baseCommand.baseSnapshotHash });
    }
  } finally {
    global.fetch = previousFetch;
    jest.clearAllMocks();
  }
});

it('does not navigate after an acknowledgment on a different quotation', () => {
  window.history.replaceState(null, '', '/app/quotations/unrelated?tab=activity');
  readSavedQuotation({ refresh, replace }, 'fixture-quote', savedHash);
  expect(replace).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
});
