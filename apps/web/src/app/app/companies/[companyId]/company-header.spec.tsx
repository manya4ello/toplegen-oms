import { renderToStaticMarkup } from 'react-dom/server';
import type { CompanyWorkspace } from '@/lib/domain';
import { dict, LOCALES } from '@/lib/i18n';
import type { CompanyHeaderKpis } from './company-header';
import { CompanyHeader } from './company-header';

const company = {
  displayName: 'Acme',
  roles: ['customer', 'supplier'],
  isActive: true,
  manager: 'Oleg Marlow',
} as unknown as CompanyWorkspace['company'];

const allKpis: CompanyHeaderKpis = {
  activeRfqs: 2,
  openQuotations: 1,
  openSalesOrders: 1,
  activePurchaseOrders: 1,
  supplierOffersPending: 1,
  receivables: '100',
  payables: '50',
};

const noKpis: CompanyHeaderKpis = {
  activeRfqs: null,
  openQuotations: null,
  openSalesOrders: null,
  activePurchaseOrders: null,
  supplierOffersPending: null,
  receivables: null,
  payables: null,
};

function renderHeader(kpis: CompanyHeaderKpis) {
  return renderToStaticMarkup(
    <CompanyHeader
      company={company}
      kpis={kpis}
      companyId="company-1"
      actions={null}
      labels={dict.en.pages.companyDetail}
      locale="en"
    />,
  );
}

describe('company header translations (BUG-218)', () => {
  it.each(LOCALES)('renders every header label in %s', (locale) => {
    const labels = dict[locale].pages.companyDetail;
    const html = renderToStaticMarkup(
      <CompanyHeader
        company={company}
        kpis={allKpis}
        companyId="company-1"
        actions={null}
        labels={labels}
        locale={locale}
      />,
    );

    expect(html).toContain(`dir="${locale === 'he' ? 'rtl' : 'ltr'}"`);
    for (const label of [
      labels.headerWorkspace,
      labels.headerCompanies,
      labels.headerCompany,
      labels.headerCustomer,
      labels.headerSupplier,
      labels.headerActive,
      labels.headerAccountManager,
      labels.headerOpenRfqs,
      labels.headerQuotations,
      labels.headerOpenOrders,
      labels.headerSales,
      labels.headerProcurement,
      labels.headerOutstandingBalance,
      labels.headerAr,
      labels.headerAp,
      labels.headerSourcing,
      labels.headerOffersAwaiting,
    ]) {
      expect(html).toContain(label);
    }
    expect(html.indexOf(labels.headerAccountManager)).toBeLessThan(html.indexOf('Oleg Marlow'));
  });

  it('uses translated inactive status', () => {
    const labels = dict.he.pages.companyDetail;
    const inactiveCompany = { ...company, isActive: false } as typeof company;
    const html = renderToStaticMarkup(
      <CompanyHeader
        company={inactiveCompany}
        kpis={allKpis}
        companyId="company-1"
        actions={null}
        labels={labels}
        locale="he"
      />,
    );
    expect(html).toContain(labels.headerInactive);
  });

  it('omits every KPI and deep link when the user can only read companies', () => {
    const html = renderHeader(noKpis);
    const labels = dict.en.pages.companyDetail;

    expect(html).toContain('Acme');
    for (const label of [
      labels.headerOpenRfqs,
      labels.headerQuotations,
      labels.headerOpenOrders,
      labels.headerOutstandingBalance,
      labels.headerSourcing,
      labels.headerAr,
      labels.headerAp,
    ]) {
      expect(html).not.toContain(label);
    }
    expect(html).not.toContain('?tab=');
  });

  it('shows only permitted metrics and links to the corresponding readable sections', () => {
    const html = renderHeader({
      activeRfqs: null,
      openQuotations: 6,
      openSalesOrders: null,
      activePurchaseOrders: 7,
      supplierOffersPending: 8,
      receivables: '101',
      payables: '50',
    });
    const labels = dict.en.pages.companyDetail;

    expect(html).toContain(labels.headerQuotations);
    expect(html).toContain(labels.headerOpenOrders);
    expect(html).toContain(labels.headerProcurement);
    expect(html).toContain(labels.headerOutstandingBalance);
    expect(html).toContain(labels.headerSourcing);
    expect(html).not.toContain(labels.headerOpenRfqs);
    expect(html).not.toContain(labels.headerSales);
    expect(html).toContain('href="/app/companies/company-1?tab=quotations"');
    expect(html).toContain('href="/app/companies/company-1?tab=procurement"');
    expect(html).toContain('href="/app/companies/company-1?tab=settings"');
    expect(html).not.toContain('tab=rfqs');
    expect(html).not.toContain('tab=orders');
    expect(html).toContain('>6</span>');
    expect(html).toContain('>7</span>');
    expect(html).toContain('>8</span>');
    expect(html).toContain('>101</span>');
    expect(html).toContain('>50</span>');
    expect(html).not.toContain('>2</span>');
    expect(html).not.toContain('>1</span>');
  });
});
