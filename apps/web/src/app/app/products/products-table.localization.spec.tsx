import { renderToStaticMarkup } from 'react-dom/server';
import { Providers } from '@/components/providers';
import type { ProductListItem } from '@/lib/domain';
import { dict, type Locale } from '@/lib/i18n';
import { ProductsTable } from './products-table';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }),
  usePathname: () => '/app/products',
  useSearchParams: () => new URLSearchParams(),
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href, ...props }: Record<string, unknown> & { children?: unknown }) => {
    delete props.scroll;
    return <a href={String(href)} {...props}>{children as never}</a>;
  },
}));

const verifiedProduct: ProductListItem = {
    id: 'verified',
    internalCode: 'SKU-1',
    defaultName: 'Sample product',
    manufacturerPartNumber: null,
    brand: 'Sample',
    manufacturer: 'Sample',
    category: 'Tools',
    baseUom: 'pcs',
    lifecycleStatus: 'verified',
    completenessScore: 100,
    costPrice: null,
    costCurrencyCode: null,
    msrpPrice: null,
    msrpCurrencyCode: null,
    isActive: true,
    tracksSerial: false,
    tracksBatch: false,
    identifiers: [],
    supplierLinksCount: 1,
};

const rows: ProductListItem[] = [
  verifiedProduct,
  { ...verifiedProduct, id: 'candidate', lifecycleStatus: 'candidate', isActive: false },
  { ...verifiedProduct, id: 'discontinued', lifecycleStatus: 'discontinued' },
];

function renderTable(locale: Locale) {
  const { products } = dict[locale].pages;
  return renderToStaticMarkup(
    <Providers initialLocale={locale}>
      <ProductsTable
        rows={rows}
        total={rows.length}
        limit={25}
        offset={0}
        labels={{
          statusHeader: dict[locale].common.status,
          totalLabel: dict[locale].common.total,
          searchPlaceholder: products.searchPlaceholder,
          table: products.table,
        }}
      />
    </Providers>,
  );
}

describe('BUG-164 product table locale', () => {
  it.each([
    ['ru', 'Продукт', 'Проверен', 'Кандидат', 'Снят с производства', 'Неактивен'],
    ['en', 'Product', 'Verified', 'Candidate', 'Discontinued', 'Inactive'],
    ['he', 'מוצר', 'מאומת', 'מועמד', 'הופסק הייצור', 'לא פעיל'],
  ] as const)('renders %s headers and status labels', (locale, product, verified, candidate, discontinued, inactive) => {
    const html = renderTable(locale);
    expect(html).toContain(product);
    expect(html).toContain(verified);
    expect(html).toContain(candidate);
    expect(html).toContain(discontinued);
    expect(html).toContain(inactive);
    expect(html).toContain(dict[locale].pages.products.table.suppliers);
    expect(html).toContain(`dir="${locale === 'he' ? 'rtl' : 'ltr'}"`);
    if (locale !== 'en') {
      expect(html).not.toContain('>Lifecycle<');
      expect(html).not.toContain('>Verified<');
    }
  });
});
