import type { CompanyWorkspace } from '@/lib/domain';
import { LOCALES, dict } from '@/lib/i18n';
import { buildTabs, companyTabLabels, isValidTab } from './company-tabs';

function workspace(roles: string[]): CompanyWorkspace {
  return {
    company: { roles },
    salesContext: { activeRfqs: 0, openSalesOrders: 0 },
    procurementContext: { activePurchaseOrders: 0 },
  } as unknown as CompanyWorkspace;
}

const counts = { quotations: 0, documents: 0, activities: 0, contacts: 0 };

describe('company tabs (FEAT-143)', () => {
  it.each(LOCALES)(
    'gives every tab its own name in %s, so Files and the iCount list cannot be confused',
    (locale) => {
      const tabs = buildTabs(
        workspace(['customer', 'supplier']),
        counts,
        companyTabLabels(dict[locale].pages.companyDetail),
      );
      const labels = tabs.map((tab) => tab.label);

      expect(labels.every((label) => label.trim().length > 0)).toBe(true);
      expect(new Set(labels).size).toBe(labels.length);
    },
  );

  it.each(['customer', 'supplier'])('offers a place for files on a %s', (role) => {
    const tabs = buildTabs(
      workspace([role]),
      counts,
      companyTabLabels(dict.ru.pages.companyDetail),
    );

    expect(tabs.map((tab) => tab.key)).toContain('files');
  });

  it('shows how many files are attached', () => {
    const tabs = buildTabs(
      workspace(['customer']),
      { ...counts, files: 2 },
      companyTabLabels(dict.en.pages.companyDetail),
    );

    expect(tabs.find((tab) => tab.key === 'files')).toMatchObject({
      label: 'Files',
      count: 2,
    });
  });

  it('names the iCount list by what it holds instead of Documents', () => {
    const tabs = buildTabs(
      workspace(['customer']),
      counts,
      companyTabLabels(dict.en.pages.companyDetail),
    );

    expect(tabs.find((tab) => tab.key === 'documents')?.label).toBe('Accounting');
  });

  it('keeps old ?tab=documents links working and accepts ?tab=files', () => {
    expect(isValidTab('documents')).toBe(true);
    expect(isValidTab('files')).toBe(true);
  });

  it('places the contracts tab right before Files, not next to it in name only', () => {
    const tabs = buildTabs(
      workspace(['customer']),
      counts,
      companyTabLabels(dict.ru.pages.companyDetail),
    );
    const keys = tabs.map((tab) => tab.key);

    expect(keys.indexOf('contracts')).toBe(keys.indexOf('files') - 1);
  });

  it('shows how many non-voided contracts this company has', () => {
    const tabs = buildTabs(
      workspace(['customer']),
      { ...counts, contracts: 3 },
      companyTabLabels(dict.en.pages.companyDetail),
    );

    expect(tabs.find((tab) => tab.key === 'contracts')).toMatchObject({
      label: 'Contracts',
      count: 3,
    });
  });

  it('accepts ?tab=contracts', () => {
    expect(isValidTab('contracts')).toBe(true);
  });
});
