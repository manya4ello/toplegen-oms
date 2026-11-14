/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { dict } from '@/lib/i18n';
import type { VatRuleDto } from '@/lib/domain';
import { jsonResponse } from '@/test-support/dom-shims.test';
import { QuotationVatRuleForm } from './quotation-vat-rule-form';

const refresh = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

const user = userEvent.setup({ delay: null });
const copy = dict.en.pages.quotationDetail.vatRule;
const ruleId = '2a0d48a6-75ab-4d3b-a4be-1e6e30d0414b';
const rule: VatRuleDto = { id: ruleId, isActive: true, countryCode: 'IL', label: 'Manual', ruleType: 'standard', rate: 0.18, isDefault: false };

function show(overrides: Partial<Parameters<typeof QuotationVatRuleForm>[0]> = {}) {
  render(<QuotationVatRuleForm quotationId="quotation-1" revisionId="r1" revisionNo={1} baseSnapshotHash={'a'.repeat(64)}
    currentRuleId={null} rules={[rule]} canEdit isDraft locale="en" copy={copy} {...overrides} />);
}
const applyButton = () => screen.getByRole('button', { name: copy.apply }) as HTMLButtonElement;
const picker = () => screen.getByRole('combobox') as HTMLSelectElement;
const savedFor = (vatRuleId: string | null) => jsonResponse({
  quotation: { id: 'quotation-1', vatRuleId }, currentRevision: { revisionId: 'r1' },
});

async function apply(answer: () => Response | Promise<Response>) {
  global.fetch = jest.fn(async () => answer()) as never;
  show();
  await user.selectOptions(picker(), ruleId);
  await user.click(applyButton());
}

describe('quotation VAT rule form', () => {
  const originalFetch = global.fetch;
  afterEach(() => { global.fetch = originalFetch; refresh.mockClear(); });

  it('tells a reader they may not change the rule and offers no control to do so', () => {
    show({ canEdit: false });

    expect(screen.getByText(copy.noPermission)).toBeTruthy();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('button', { name: copy.apply })).toBeNull();
  });

  it('offers no control once the revision has left draft', () => {
    show({ isDraft: false });

    expect(screen.getByText(copy.locked)).toBeTruthy();
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('sends the exact revision and hash the operator was looking at, then refreshes once', async () => {
    await apply(() => savedFor(ruleId));

    expect(await screen.findByText(copy.saved)).toBeTruthy();
    const [url, init] = (global.fetch as jest.Mock).mock.calls[0]!;
    expect(url).toBe('/api/proxy/quotations/quotation-1/vat-rule');
    expect(JSON.parse(init.body)).toEqual({ revisionId: 'r1', revisionNo: 1, baseSnapshotHash: 'a'.repeat(64), vatRuleId: ruleId });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it.each<[string, () => Response | Promise<Response>, string, boolean]>([
    ['a stale revision (409)', () => jsonResponse({ code: 'STALE_QUOTATION_REVISION' }, 409), copy.stale, true],
    ['a server failure (500)', () => jsonResponse({}, 500), copy.outcomeUnknown, true],
    ['a lost connection', () => { throw new TypeError('network lost'); }, copy.outcomeUnknown, true],
    ['an answer for a different rule', () => savedFor('other-rule'), copy.outcomeUnknown, true],
  ])('after %s never claims success, locks the form and asks for a reload', async (_name, answer, message, locked) => {
    await apply(answer);

    expect((await screen.findByRole('status')).textContent).toBe(message);
    expect(screen.queryByText(copy.saved)).toBeNull();
    expect(applyButton().disabled).toBe(locked);
    expect(picker().disabled).toBe(locked);
    expect(screen.getByRole('button', { name: copy.reload })).toBeTruthy();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('answers a plain rejection with a failure message and leaves the form usable', async () => {
    await apply(() => jsonResponse({ message: 'invalid' }, 400));

    expect((await screen.findByRole('status')).textContent).toBe(copy.failed);
    expect(applyButton().disabled).toBe(false);
    expect(screen.queryByRole('button', { name: copy.reload })).toBeNull();
  });
});
