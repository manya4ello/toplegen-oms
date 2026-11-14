import { renderToStaticMarkup } from 'react-dom/server';
import { dict, LOCALES } from '@/lib/i18n';
import { ContractDuplicateNotice } from './contract-duplicate-notice';

const duplicate = {
  existingContractId: '33333333-3333-4333-8333-333333333333',
  existingContractNo: 'CTR-2026-0042',
};
const number = 'A-1 / 2026';

describe('ContractDuplicateNotice (D2)', () => {
  const markupFor = (locale: (typeof LOCALES)[number]) =>
    renderToStaticMarkup(
      <ContractDuplicateNotice copy={dict[locale].pages.contracts.duplicate} number={number} duplicate={duplicate} />,
    );

  it.each(LOCALES)('names the entered number and the existing contract and links to it in %s', (locale) => {
    const html = markupFor(locale);

    expect(html).toContain(number);
    expect(html).toContain(duplicate.existingContractNo);
    expect(html).toContain(`href="/app/contracts/${duplicate.existingContractId}"`);
    // Both placeholders must be substituted, not printed.
    expect(html).not.toContain('{number}');
    expect(html).not.toContain('{contractNo}');
    expect(html).toContain('role="alert"');
  });

  it.each(LOCALES)('offers no way to create the contract anyway in %s', (locale) => {
    const html = markupFor(locale);

    expect(html).not.toContain('<button');
    expect(html).not.toContain('<input');
    expect([...html.matchAll(/<a\b/g)]).toHaveLength(1);
  });
});
