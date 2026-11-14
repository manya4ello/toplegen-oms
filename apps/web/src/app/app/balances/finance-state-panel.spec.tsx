import { renderToStaticMarkup } from 'react-dom/server';
import type { LiquidityPicture, VatRecoveryPicture } from '@/lib/domain';
import {
  FinanceStatePanel,
  FINANCE_STATE_COPY,
} from './finance-state-panel';

let currentLocale: 'ru' | 'en' | 'he' = 'en';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: jest.fn() }),
}));

jest.mock('@/components/providers', () => ({
  useLocale: () => ({ locale: currentLocale }),
}));

const liquidity: LiquidityPicture = {
  baseCurrencyCode: 'ILS',
  totalBaseAmount: null,
  state: 'partial',
  generatedAt: '2026-07-14T10:00:00.000Z',
  accounts: [
    {
      id: 'liquidity-1',
      sourceSnapshotKey: 'bank-export-1',
      accountKey: 'bank-usd-main',
      accountName: 'Main USD account',
      accountType: 'bank',
      currencyCode: 'USD',
      balanceAmount: '1000.00',
      baseAmount: null,
      baseCurrencyCode: 'ILS',
      status: 'available',
      source: 'bank_csv',
      capturedAt: '2026-07-14T09:00:00.000Z',
      sourceFreshAt: '2026-07-14T09:00:00.000Z',
      freshness: {
        at: '2026-07-14T09:00:00.000Z',
        ageSeconds: 90_000,
        stale: true,
      },
      unavailableReason: 'base_fx_unavailable:USD/ILS',
    },
  ],
};

const vat: VatRecoveryPicture = {
  generatedAt: '2026-07-14T10:00:00.000Z',
  availableSources: [
    {
      id: 'fiscal-2',
      docNo: 'SUP-INV-2',
      docType: 'supplier_tax_invoice',
      companyName: 'Supplier Two',
      currencyCode: 'USD',
      vatAmount: '18.00',
      provider: 'icount',
      issuedAt: '2026-07-14T08:00:00.000Z',
    },
  ],
  items: [
    {
      id: 'vat-1',
      sourceFiscalDocumentId: 'fiscal-1',
      sourceFiscalDocumentNo: 'SUP-INV-1',
      sourceFiscalDocumentType: 'supplier_tax_invoice',
      sourcePurchaseOrderId: null,
      sourcePurchaseOrderNo: null,
      companyId: null,
      status: 'claimable',
      currencyCode: 'USD',
      vatAmount: '17.00',
      source: 'icount',
      sourceReference: 'SUP-INV-1',
      sourceFreshAt: '2026-07-14T08:00:00.000Z',
      freshness: {
        at: '2026-07-14T08:00:00.000Z',
        ageSeconds: 1_000,
        stale: false,
      },
      unavailableReason: null,
      submittedAt: null,
      confirmedAt: null,
      expectedAt: null,
      receivedAt: null,
      revision: 1,
      updatedAt: '2026-07-14T08:00:00.000Z',
    },
  ],
};

describe('FinanceStatePanel', () => {
  it.each(['ru', 'en', 'he'] as const)(
    'renders localized liquidity/VAT controls and source evidence in %s',
    (locale) => {
      currentLocale = locale;
      const html = renderToStaticMarkup(
        <FinanceStatePanel liquidity={liquidity} vat={vat} />,
      );
      const copy = FINANCE_STATE_COPY[locale];
      expect(html).toContain(copy.heading);
      expect(html).toContain(copy.liquidity);
      expect(html).toContain(copy.vat);
      expect(html).toContain(copy.saveSnapshot);
      expect(html).toContain('bank_csv');
      expect(html).toContain('base_fx_unavailable:USD/ILS');
      expect(html).toContain('SUP-INV-1');
      expect(html).toContain('SUP-INV-2');
    },
  );

  it('keeps an incomplete base-currency picture unavailable rather than rendering zero', () => {
    currentLocale = 'en';
    const html = renderToStaticMarkup(
      <FinanceStatePanel liquidity={liquidity} vat={vat} />,
    );
    expect(html).toContain('Base-currency total: Unavailable');
    expect(html).not.toContain('Base-currency total: 0 ILS');
  });

  it('does not lose precision when rendering a valid DECIMAL(18,2) total', () => {
    currentLocale = 'en';
    const exactLiquidity: LiquidityPicture = {
      ...liquidity,
      accounts: [
        {
          ...liquidity.accounts[0]!,
          status: 'available',
          balanceAmount: '9999999999999999.99',
          baseAmount: '9999999999999999.99',
          unavailableReason: null,
        },
      ],
    };
    const html = renderToStaticMarkup(
      <FinanceStatePanel liquidity={exactLiquidity} vat={vat} />,
    );
    expect(html).toContain(
      'Base-currency total: 9999999999999999.99 ILS',
    );
  });

  it('renders load failures explicitly instead of claiming there is no data', () => {
    currentLocale = 'en';
    const html = renderToStaticMarkup(
      <FinanceStatePanel
        liquidity={{ ...liquidity, accounts: [] }}
        vat={{ ...vat, items: [], availableSources: [] }}
        liquidityLoadFailed
        vatLoadFailed
      />,
    );
    expect(html).toContain(FINANCE_STATE_COPY.en.loadFailed);
    expect(html).not.toContain(FINANCE_STATE_COPY.en.noAccounts);
    expect(html).not.toContain(FINANCE_STATE_COPY.en.noVat);
  });
});
