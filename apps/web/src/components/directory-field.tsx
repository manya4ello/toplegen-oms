'use client';

import { useCallback, useEffect, useState } from 'react';
import { AutocompleteSelect, type AutocompleteOption } from './autocomplete-select';
import { useLocale } from './providers';
import type { ReferenceBootstrap } from '@/lib/domain';
import { INCOTERMS_2020_CODES } from '@/app/app/rfqs/rfq-incoterms';

export type ReferenceKind = 'currency' | 'unit' | 'brand' | 'manufacturer' | 'category';
type Kind =
  | ReferenceKind
  | 'company'
  | 'product'
  | 'employee'
  | 'employeeName'
  | 'role'
  | 'contact'
  | 'quotation'
  | 'outgoingOrder'
  | 'incomingOrder'
  | 'claimOrder';

const copy = {
  en: {
    choose: 'Choose a result',
    search: 'Search directory',
    empty: 'No matches',
    error: 'Directory unavailable',
    loading: 'Loading…',
    clear: 'Clear selection',
    place: 'Named place of delivery',
  },
  ru: {
    choose: 'Выберите результат',
    search: 'Найти в справочнике',
    empty: 'Ничего не найдено',
    error: 'Справочник недоступен',
    loading: 'Загрузка…',
    clear: 'Очистить выбор',
    place: 'Место поставки',
  },
  he: {
    choose: 'בחרו תוצאה',
    search: 'חיפוש במדריך',
    empty: 'אין תוצאות',
    error: 'המדריך אינו זמין',
    loading: 'בטעינה…',
    clear: 'ניקוי הבחירה',
    place: 'מקום המסירה',
  },
};

function referenceOptions(data: ReferenceBootstrap, kind: ReferenceKind): AutocompleteOption[] {
  if (kind === 'currency')
    return data.currencies.map((c) => ({
      value: c.code,
      label: c.code,
      secondary: [c.name, c.symbol].filter(Boolean).join(' · '),
    }));
  if (kind === 'category')
    return data.categories.map((c) => ({ key: c.id, value: c.name, label: c.name, secondary: c.code }));
  const values = kind === 'unit' ? data.unitsOfMeasure : kind === 'brand' ? data.brands : data.manufacturers;
  return values.map((value) => ({ value, label: value }));
}

type DirectoryRow = {
  id: string;
  code: string;
  displayName: string;
  defaultName: string;
  fullName: string;
  login: string;
  email: string;
  internalCode: string;
  manufacturerPartNumber: string;
  countryCode: string;
  taxId: string;
  legalName: string;
  isActive: boolean;
  roles: string[];
  status: string;
  poNo: string;
  orderNo: string;
  quotationNo: string;
  supplierCompanyName: string;
  customerCompanyName: string;
  requesterCompanyName: string;
};
async function getDirectory(path: string, signal: AbortSignal) {
  const response = await fetch('/api/proxy/' + path, { credentials: 'include', signal, cache: 'no-store' });
  if (!response.ok) throw new Error('Directory unavailable');
  return response.json();
}

type RecordKind = 'company' | 'product' | 'quotation' | 'incomingOrder' | 'outgoingOrder' | 'claimOrder';

const recordResources: Record<RecordKind, string> = {
  company: 'companies',
  product: 'products',
  quotation: 'quotations',
  incomingOrder: 'purchase-orders',
  outgoingOrder: 'sales-orders',
  claimOrder: 'sales-orders',
};

function recordOption(kind: RecordKind, row: DirectoryRow): AutocompleteOption | null {
  if (
    kind === 'incomingOrder' &&
    !['confirmed_by_supplier', 'in_transit', 'partially_received'].includes(row.status)
  )
    return null;
  if (kind === 'outgoingOrder' && !['confirmed', 'in_progress', 'partially_fulfilled'].includes(row.status))
    return null;
  if (kind === 'company')
    return {
      value: row.id,
      label: row.displayName,
      secondary: [row.legalName, row.countryCode, row.taxId, row.id].filter(Boolean).join(' · '),
    };
  if (kind === 'product')
    return {
      value: row.id,
      label: row.defaultName,
      secondary: [row.internalCode, row.manufacturerPartNumber, row.id].filter(Boolean).join(' · '),
    };
  const label = row.poNo || row.orderNo || row.quotationNo;
  return {
    key: row.id,
    value: kind === 'claimOrder' ? label : row.id,
    label,
    secondary: [row.supplierCompanyName || row.customerCompanyName || row.requesterCompanyName, row.id]
      .filter(Boolean)
      .join(' · '),
  };
}

async function searchRecords(
  kind: RecordKind,
  params: URLSearchParams,
  signal: AbortSignal,
  activeSupplier = false,
) {
  const rows: AutocompleteOption[] = [];
  if (kind === 'quotation') params.set('status', 'accepted');
  let offset = 0;
  do {
    params.set('offset', String(offset));
    const page = await getDirectory(recordResources[kind] + '?' + params, signal);
    for (const row of page.items as DirectoryRow[]) {
      if (activeSupplier && (!row.isActive || !row.roles.includes('supplier'))) continue;
      const option = recordOption(kind, row);
      if (option) rows.push(option);
    }
    offset += page.items.length;
    if (!page.items.length || !(offset < page.total)) break;
    // Empty focus shows the first eligible choices. A search includes all matching pages,
    // including different entities sharing a display name.
  } while (params.get('q')?.trim() || rows.length < 30);
  return rows;
}

interface Props {
  kind: Kind;
  value: string;
  onChange: (value: string, label: string) => void;
  label?: string;
  selectedLabel?: string;
  companyId?: string;
  companyRole?: string;
  activeSupplier?: boolean;
  allRolesLabel?: string;
  documentary?: boolean;
  retainSelectionWhileSearching?: boolean;
  autoFocus?: boolean;
  required?: boolean;
  disabled?: boolean;
  inputId?: string;
  testId?: string;
  name?: string;
  ariaLabel?: string;
  ariaInvalid?: boolean;
  ariaDescribedBy?: string;
  onSearchText?: (text: string) => void;
}

export function DirectoryField({
  kind,
  value,
  onChange,
  selectedLabel,
  label,
  companyRole,
  companyId,
  activeSupplier,
  allRolesLabel,
  documentary,
  onSearchText,
  retainSelectionWhileSearching,
  ...props
}: Props) {
  const c = copy[useLocale().locale];
  const load = useCallback(
    async (query: string, signal: AbortSignal) => {
      const q = query.trim().toLowerCase();
      const params = new URLSearchParams({ q: query, limit: '50' });
      if (companyRole) params.set('roles', companyRole);
      let options: AutocompleteOption[];
      if (
        kind === 'quotation' ||
        kind === 'outgoingOrder' ||
        kind === 'incomingOrder' ||
        kind === 'claimOrder' ||
        kind === 'company' ||
        kind === 'product'
      ) {
        return searchRecords(kind, params, signal, activeSupplier);
      }
      if (kind === 'role' || kind === 'employee' || kind === 'employeeName' || kind === 'contact') {
        const path =
          kind === 'role'
            ? 'roles'
            : kind === 'contact'
              ? 'companies/' + encodeURIComponent(companyId ?? '') + '/contacts'
              : 'api/v1/tasks/assignees';
        const data = await getDirectory(path, signal);
        options = (data.items as DirectoryRow[]).map((row) => {
          const label = kind === 'contact' ? row.fullName : row.displayName;
          return {
            key: row.id || row.code,
            value: kind === 'role' ? row.code : kind === 'employeeName' ? label : row.id,
            label,
            secondary: [row.login || row.code || row.email, row.id].filter(Boolean).join(' · '),
          };
        });
      } else {
        options = referenceOptions(await getDirectory('reference-data/bootstrap', signal), kind);
      }
      if (kind === 'role' && allRolesLabel) options.unshift({ value: '*', label: allRolesLabel });
      return options.filter((o) => [o.label, o.secondary].some((text) => text?.toLowerCase().includes(q)));
    },
    [kind, companyRole, companyId, activeSupplier, allRolesLabel],
  );
  return (
    <AutocompleteSelect
      {...props}
      ariaLabel={props.ariaLabel ?? (props.inputId ? undefined : label)}
      selectionRequiredLabel={documentary || onSearchText ? undefined : c.choose}
      clearSelectionOnSearch={!documentary && !onSearchText && !retainSelectionWhileSearching}
      disabled={props.disabled || (kind === 'contact' && !companyId)}
      value={value}
      loadOptions={load}
      selectedOption={selectedLabel && value ? { value, label: selectedLabel } : undefined}
      textValue={selectedLabel ?? value}
      onTextChange={onSearchText ?? (documentary ? (text) => onChange(text, text) : undefined)}
      onChange={onChange}
      placeholder={label ?? c.search}
      clearLabel={c.clear}
      errorLabel={c.error}
      typeToSearchLabel={c.empty}
      noResultsLabel={c.empty}
      loadingLabel={c.loading}
    />
  );
}

export function useRecipientLabels(source: 'role' | 'employee', enabled: boolean) {
  const [labels, setLabels] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const path = source === 'role' ? 'roles' : 'api/v1/tasks/assignees';
    void getDirectory(path, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) {
          setLabels(
            Object.fromEntries(
              data.items.map((row: DirectoryRow) => [source === 'role' ? row.code : row.id, row.displayName]),
            ),
          );
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setLabels({});
      });
    return () => controller.abort();
  }, [source, enabled]);
  return labels;
}

export function DeliveryTermsField({
  value,
  onChange,
  label = 'Incoterms',
  ...props
}: Pick<Props, 'value' | 'label' | 'required' | 'disabled' | 'testId' | 'inputId' | 'documentary'> & {
  onChange: (value: string) => void;
}) {
  const c = copy[useLocale().locale];
  const [, first = '', rest = ''] = /^(\S+)(?:\s(.*))?$/s.exec(value) ?? [];
  const known = INCOTERMS_2020_CODES.some((code) => code === first);
  const place = known ? rest : value;
  return (
    <div className="grid gap-1">
      <select
        id={props.inputId}
        aria-label={label}
        className="w-full rounded-input border border-border-1 bg-surface px-2 py-1.5 text-sm"
        value={known ? first : ''}
        required={props.required && !props.documentary && !value}
        disabled={props.disabled}
        onChange={(event) =>
          onChange(
            event.target.value
              ? [event.target.value, place].filter(Boolean).join(' ')
              : props.documentary
                ? place
                : '',
          )
        }
      >
        <option value="">Incoterms</option>
        {INCOTERMS_2020_CODES.map((code) => (
          <option key={code}>{code}</option>
        ))}
      </select>
      <input
        aria-label={c.place}
        placeholder={c.place}
        data-testid={props.testId}
        disabled={props.disabled || (!known && !value && !props.documentary)}
        required={props.required && !known && props.documentary}
        className="w-full rounded-input border border-border-1 bg-surface px-2 py-1.5 text-sm"
        value={place}
        onChange={(event) => onChange([known ? first : '', event.target.value].filter(Boolean).join(' '))}
      />
    </div>
  );
}
