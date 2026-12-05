/** @jest-environment jsdom */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DataTable, DATA_TABLE_COPY, getPinnedColumnPositionStyle, type DataTableColumn } from './data-table';
import { Providers } from './providers';
import { ClaimsTable } from '@/app/app/claims/claims-table';
import { SupportTable, type TicketItem } from '@/app/app/support/support-table';
import { trialStatusLabel, TrialsTable } from '@/app/app/trials/trials-table';
import type { ClaimListItem, TrialCaseListItem } from '@/lib/domain';
import { dict, type Locale } from '@/lib/i18n';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }),
  usePathname: () => '/app/items',
  useSearchParams: () => new URLSearchParams(),
}));

type Row = { id: string; name: string };
const rows: Row[] = [{ id: 'one', name: 'One' }, { id: 'two', name: 'Two' }];
const nameColumn: DataTableColumn<Row>[] = [{ id: 'name', header: 'Name', cell: (row) => row.name, sortable: true }];
const user = userEvent.setup({ delay: null });

afterEach(() => window.localStorage.clear());

/** Rows 3-4 of 10 on page 2 of 5, unless a spec says otherwise. */
function renderTable(locale: Locale, options: { rows?: Row[]; total?: number; filtered?: boolean } = {}) {
  const tableRows = options.rows ?? rows;
  return render(
    <Providers initialLocale={locale}>
      <DataTable
        id={`table-${locale}`}
        rows={tableRows}
        total={options.total ?? tableRows.length}
        limit={2}
        offset={2}
        columns={nameColumn}
        rowKey={(row) => row.id}
        filterChips={options.filtered ? [{ id: 'status', label: 'Open', removeKeys: ['status'] }] : undefined}
      />
    </Providers>,
  );
}

describe('table chrome in each language', () => {
  it.each([
    ['en', 'ltr', 'Search table', 'Columns', 'Row density', '3–4 of 10', 'Page 2 of 5'],
    ['ru', 'ltr', 'Поиск по таблице', 'Столбцы', 'Плотность строк', '3–4 из 10', 'Страница 2 из 5'],
    ['he', 'rtl', 'חיפוש בטבלה', 'עמודות', 'צפיפות השורות', '3–4 מתוך 10', 'עמוד 2 מתוך 5'],
  ] as const)('%s: %s direction, search, columns, density, range and page position', (locale, direction, search, columns, density, range, page) => {
    const { container } = renderTable(locale, { total: 10 });

    expect(container.querySelector('[dir]')?.getAttribute('dir')).toBe(direction);
    expect(screen.getByLabelText(search)).toBeTruthy();
    expect(screen.getByRole('button', { name: columns })).toBeTruthy();
    expect(screen.getByLabelText(density)).toBeTruthy();
    expect(container.textContent).toContain(range);
    expect(screen.getByRole('status', { name: page })).toBeTruthy();
  });

  it.each(['en', 'ru', 'he'] as const)('%s: every label and announcement has text', (locale) => {
    const blank: string[] = [];
    const visit = (path: string, value: unknown): void => {
      const resolved = typeof value === 'function' ? (value as (...args: string[]) => unknown)('2', '5') : value;
      if (resolved && typeof resolved === 'object') {
        for (const [key, inner] of Object.entries(resolved)) visit(`${path}.${key}`, inner);
      } else if (typeof resolved !== 'string' || resolved.trim() === '' || resolved.includes('undefined')) blank.push(path);
    };
    visit(locale, DATA_TABLE_COPY[locale]);
    expect(blank).toEqual([]);
  });

  it.each([
    ['en', 'No matches for current filters', 'Try removing filters or changing the date range.', 'Clear all filters'],
    ['ru', 'По текущим фильтрам ничего не найдено', 'Попробуйте убрать фильтры или изменить диапазон дат.', 'Сбросить все фильтры'],
    ['he', 'לא נמצאו תוצאות למסננים הנוכחיים', 'אפשר להסיר מסננים או לשנות את טווח התאריכים.', 'ניקוי כל המסננים'],
  ] as const)('%s: an empty filtered table says nothing matched and offers to clear the filters', (locale, title, hint, clear) => {
    renderTable(locale, { rows: [], total: 0, filtered: true });

    expect(screen.getByText(title)).toBeTruthy();
    expect(screen.getByText(hint)).toBeTruthy();
    expect(screen.getByRole('button', { name: clear })).toBeTruthy();
  });

  it.each([
    ['en', 'No items yet'],
    ['ru', 'Пока нет элементов'],
    ['he', 'עדיין אין פריטים'],
  ] as const)('%s: an empty unfiltered table says there are no items', (locale, text) => {
    renderTable(locale, { rows: [], total: 0 });

    expect(screen.getByText(text)).toBeTruthy();
  });
});

describe('Hebrew right-to-left layout', () => {
  const arrowFlipped = (name: string) => screen.getByRole('button', { name }).querySelector('svg')?.getAttribute('style')?.includes('scaleX(-1)') ?? false;

  it.each([
    ['en', [false, true]],
    ['ru', [false, true]],
    ['he', [true, false]],
  ] as const)('%s: the previous and next arrows are flipped as %j', (locale, flipped) => {
    renderTable(locale, { total: 10 });

    expect([arrowFlipped(DATA_TABLE_COPY[locale].previousPage), arrowFlipped(DATA_TABLE_COPY[locale].nextPage)]).toEqual(flipped);
  });

  it('keeps the numbers of the range left-to-right inside the Hebrew sentence', () => {
    const { container } = renderTable('he', { total: 10 });

    expect([...container.querySelectorAll('bdi[dir="ltr"]')].map((el) => el.textContent)).toEqual(expect.arrayContaining(['3–4', '10']));
  });

  it('keeps left and right pins on the physical edges', () => {
    expect(getPinnedColumnPositionStyle('left', 72, 144)).toEqual({ position: 'sticky', left: 72 });
    expect(getPinnedColumnPositionStyle('right', 72, 144)).toEqual({ position: 'sticky', right: 144 });
    expect(getPinnedColumnPositionStyle(false, 72, 144)).toEqual({});
  });

  it('offsets pinned cells away from the selection column that sits on the physical right', () => {
    const id = 'rtl-selectable-pinning';
    window.localStorage.setItem(`dt.${id}.pinning`, JSON.stringify({ left: ['physical-left'], right: ['physical-right'] }));
    render(
      <Providers initialLocale="he">
        <DataTable
          id={id}
          rows={[{ id: 'row-1', left: 'Left row', center: 'Center row', right: 'Right row' }]}
          total={1}
          limit={10}
          offset={0}
          columns={[
            { id: 'physical-left', header: 'Left pinned', cell: (row) => row.left, width: '120px' },
            { id: 'center', header: 'Center', cell: (row) => row.center, width: '120px' },
            { id: 'physical-right', header: 'Right pinned', cell: (row) => row.right, width: '120px' },
          ]}
          rowKey={(row) => row.id}
          renderBulkActions={() => <button type="button">Bulk action</button>}
        />
      </Providers>,
    );
    const header = (name: string) => screen.getByRole('columnheader', { name: new RegExp(name) });
    const cell = (name: string) => screen.getByRole('cell', { name });

    expect(screen.getByLabelText(DATA_TABLE_COPY.he.selectRow('1'))).toBeTruthy();
    for (const [pinned, edge, offset] of [[header('Left pinned'), 'left', '0px'], [cell('Left row'), 'left', '0px'], [header('Right pinned'), 'right', '40px'], [cell('Right row'), 'right', '40px']] as const) {
      expect([pinned.style.position, pinned.style[edge]]).toEqual(['sticky', offset]);
    }
    expect(header('Center').style.position).toBe('');
  });

  it('pins a column to the left edge when asked from the columns menu', async () => {
    renderTable('he');
    expect(screen.getByRole('columnheader', { name: /Name/ }).style.position).toBe('');

    await user.click(screen.getByRole('button', { name: DATA_TABLE_COPY.he.columns }));
    await user.click(screen.getByRole('button', { name: `${DATA_TABLE_COPY.he.pinLeft}: Name` }));

    const header = screen.getByRole('columnheader', { name: /Name/ });
    expect([header.style.position, header.style.left]).toEqual(['sticky', '0px']);
  });
});

describe('columns menu', () => {
  it('is a labelled group of native checkboxes that opens from its button, not a menu', async () => {
    renderTable('en');
    const trigger = screen.getByRole('button', { name: 'Columns' });
    const group = document.getElementById(trigger.getAttribute('aria-controls') as string) as HTMLElement;

    expect(group.getAttribute('role')).toBe('group');
    expect(group.hidden).toBe(true);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    await user.click(trigger);

    expect(group.hidden).toBe(false);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(within(group).getByRole('checkbox', { name: 'Name' })).toBeTruthy();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.queryByRole('menuitem')).toBeNull();
  });

  it('closes on Escape and returns focus to its button, and ignores other keys', async () => {
    renderTable('en');
    const trigger = screen.getByRole('button', { name: 'Columns' });
    await user.click(trigger);

    await user.keyboard('{ArrowDown}');
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    screen.getByRole('checkbox', { name: 'Name' }).focus();
    await user.keyboard('{Escape}');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
  });
});

// The three list pages share the table above, so one table of cases covers
// "a status code is never shown raw" instead of one spec per page.
const noon = '2026-09-23T12:00:00.000Z';
const claim: ClaimListItem = {
  id: 'claim-1', claimNo: 'CLM-1', status: 'under_review', claimType: 'from_customer', causeType: 'defect',
  clientCompanyName: 'Acme', responsibleUser: 'Oleg', linkedOrderNo: null, claimAmount: null, currencyCode: null,
  dueAt: noon, createdAt: noon, isOverdue: false, itemsCount: 1,
};
const ticket: TicketItem = {
  id: 'ticket-1', ticketNo: 'TCK-1', subject: 'Invoice question', priority: 'urgent', status: 'waiting_for_customer',
  category: 'billing', assignedToName: null, messageCount: 3, hasUnread: true, unreadCount: 2, createdAt: noon, updatedAt: noon,
};
const trial: TrialCaseListItem = {
  id: 'trial-1', caseNo: 'TRL-1', status: 'awaiting_report', clientCompanyId: 'company-1', clientCompanyName: 'Acme',
  clientContactName: 'Miriam', responsibleUser: 'Oleg', issuedAt: noon, dueAt: '2026-10-14T12:00:00.000Z', itemsCount: 2, isOverdue: false,
};

function renderClaims(locale: Locale, overrides: Partial<ClaimListItem> = {}) {
  const t = dict[locale];
  const p = t.pages.claims;
  return render(
    <Providers initialLocale={locale}>
      <ClaimsTable rows={[{ ...claim, ...overrides }]} labels={{
        copy: p, locale, statusHeader: t.common.status, totalLabel: t.common.total, due: p.due, owner: p.owner,
        overdueTag: p.overdueTag, searchPlaceholder: p.searchPlaceholder,
        typeLabels: { from_customer: p.typeFromCustomer, to_supplier: p.typeToSupplier }, causeLabels: { defect: p.causeDefect },
      }} />
    </Providers>,
  );
}
function renderSupport(locale: Locale, overrides: Partial<TicketItem> = {}) {
  return render(
    <Providers initialLocale={locale}>
      <SupportTable rows={[{ ...ticket, ...overrides }]} labels={dict[locale].pages.support} locale={locale} />
    </Providers>,
  );
}
function renderTrials(locale: Locale, overrides: Partial<TrialCaseListItem> = {}) {
  const t = dict[locale];
  const copy = t.pages.trials;
  return render(
    <Providers initialLocale={locale}>
      <TrialsTable rows={[{ ...trial, ...overrides }]} labels={{
        copy, locale, statusHeader: t.common.status, totalLabel: t.common.total, items: copy.items, issued: copy.issued,
        due: copy.due, owner: copy.owner, overdueTag: copy.overdueTag, searchPlaceholder: copy.searchPlaceholder,
      }} />
    </Providers>,
  );
}

const listPages = [
  {
    page: 'claims', rawStatus: 'under_review',
    renderWith: (locale: Locale, status: string) => renderClaims(locale, { status: status as ClaimListItem['status'] }),
    known: (locale: Locale) => dict[locale].pages.claims.statuses.under_review,
    fallback: (locale: Locale) => dict[locale].pages.claims.unknownValue,
  },
  {
    page: 'support', rawStatus: 'waiting_for_customer',
    renderWith: (locale: Locale, status: string) => renderSupport(locale, { status }),
    known: (locale: Locale) => dict[locale].pages.support.statuses.waiting_for_customer,
    fallback: (locale: Locale) => dict[locale].pages.support.statuses.unknown,
  },
  {
    page: 'trials', rawStatus: 'awaiting_report',
    renderWith: (locale: Locale, status: string) => renderTrials(locale, { status } as Partial<TrialCaseListItem>),
    known: (locale: Locale) => dict[locale].pages.trials.statuses.awaiting_report,
    fallback: (locale: Locale) => dict[locale].pages.trials.unknownValue,
  },
] as const;
const locales = ['ru', 'en', 'he'] as const;
const cases = listPages.flatMap((entry) => locales.map((locale) => [entry.page, locale, entry] as const));

describe('list pages show translated status labels, never raw codes', () => {
  it.each(cases)('%s in %s: a known status reads as its translated label', (_page, locale, entry) => {
    const { container } = entry.renderWith(locale, entry.rawStatus);

    expect(screen.getByText(entry.known(locale))).toBeTruthy();
    expect(entry.known(locale)).not.toBe(entry.rawStatus);
    expect(container.innerHTML).not.toContain(entry.rawStatus);
  });

  it.each(cases)('%s in %s: a status this build does not know reads as a neutral fallback label', (_page, locale, entry) => {
    const { container } = entry.renderWith(locale, 'future_status');

    expect(screen.getByText(entry.fallback(locale))).toBeTruthy();
    expect(container.innerHTML).not.toContain('future_status');
  });
});

describe('list pages format dates and row details for the reader language', () => {
  it.each([
    ['en', '23/09/2026', '14/10/2026'],
    ['ru', '23.09.2026', '14.10.2026'],
    ['he', '23.9.2026', '14.10.2026'],
  ] as const)('%s: claim due, ticket update and trial issue and due dates read as %s and %s', (locale, date, trialDue) => {
    const text = (render: (locale: Locale) => { container: HTMLElement; unmount: () => void }) => {
      const { container, unmount } = render(locale);
      const content = container.textContent ?? '';
      unmount();
      window.localStorage.clear();
      return content;
    };

    expect(text(renderClaims)).toContain(date);
    expect(text(renderSupport)).toContain(date);
    const trials = text(renderTrials);
    expect(trials).toContain(date);
    expect(trials).toContain(trialDue);
  });

  it.each([
    ['en', 'New: 2'],
    ['ru', 'Новых: 2'],
    ['he', 'חדשות: 2'],
  ] as const)('%s: a ticket with unread replies shows the unread count as "%s"', (locale, unread) => {
    renderSupport(locale);

    expect(screen.getByText(unread)).toBeTruthy();
  });

  it.each(locales)('%s: a ticket priority this build does not know reads as a fallback label', (locale) => {
    const { container } = renderSupport(locale, { priority: 'future_priority' });

    expect(screen.getByText(dict[locale].pages.support.priorities.unknown)).toBeTruthy();
    expect(container.innerHTML).not.toContain('future_priority');
  });

  it.each(locales)('%s: a claim type this build does not know reads as a fallback label', (locale) => {
    renderClaims(locale, { claimType: 'future_type' as ClaimListItem['claimType'] });

    expect(screen.getByText(dict[locale].pages.claims.unknownValue)).toBeTruthy();
  });
});

describe('trial statuses', () => {
  const statuses = ['open', 'awaiting_report', 'successful', 'unsuccessful', 'inconclusive', 'converted', 'returned'] as const;

  it.each(locales)('%s: each of the seven statuses has its own translated label', (locale) => {
    const labels = statuses.map((status) => trialStatusLabel(status, dict[locale].pages.trials));

    expect(labels.filter((label, i) => label === statuses[i] || label.trim() === '')).toEqual([]);
    expect(new Set(labels).size).toBe(statuses.length);
  });
});
