'use client';

import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { AutocompleteSelect } from '@/components/autocomplete-select';
import { useLocale } from '@/components/providers';
import { searchCompanyCities, searchCompanyCountries } from '@/lib/company-geography';

export type CompanyChoices = {
  countryCode: string;
  city: string;
  manager: string;
  managerUserId: string | null;
};

const copy = {
  en: {
    search: 'Search by name',
    city: 'Type a city name',
    countryFirst: 'Select a country to search for a city.',
    confirmCity: 'The country changed. Select a city in this country or clear the saved city.',
    clear: 'Clear',
    failed: 'Could not load options. Type again or reopen the list.',
    loading: 'Loading…',
    empty: 'No matches',
    more: 'more results',
    self: 'Your account is assigned to this company.',
  },
  ru: {
    search: 'Поиск по названию или имени',
    city: 'Введите название города',
    countryFirst: 'Выберите страну для поиска города.',
    confirmCity: 'Страна изменилась. Выберите город в этой стране или очистите сохранённый город.',
    clear: 'Очистить',
    failed: 'Не удалось загрузить варианты. Измените поиск или откройте список снова.',
    loading: 'Загрузка…',
    empty: 'Совпадений нет',
    more: 'ещё вариантов',
    self: 'Вы назначены ответственным за эту компанию.',
  },
  he: {
    search: 'חיפוש לפי שם',
    city: 'הקלידו שם עיר',
    countryFirst: 'יש לבחור מדינה כדי לחפש עיר.',
    confirmCity: 'המדינה השתנתה. יש לבחור עיר במדינה זו או לנקות את העיר השמורה.',
    clear: 'ניקוי',
    failed: 'לא ניתן לטעון אפשרויות. נסו חיפוש נוסף או פתחו שוב את הרשימה.',
    loading: 'טוען…',
    empty: 'לא נמצאו התאמות',
    more: 'תוצאות נוספות',
    self: 'החשבון שלך אחראי לחברה זו.',
  },
};
interface Employee {
  id: string;
  displayName: string;
  position?: string | null;
}
async function employees(
  query: string,
  signal: AbortSignal,
): Promise<{ items: Employee[]; selfOnly: boolean }> {
  const response = await fetch('/api/proxy/companies/manager-options?' + new URLSearchParams({ q: query }), {
    credentials: 'include',
    cache: 'no-store',
    signal,
  });
  if (!response.ok) throw new Error('Employee options unavailable');
  return response.json();
}

export function CompanyFieldChoices({
  value,
  onChange,
  cityPending,
  onCityPending,
  disabled = false,
  creating = false,
}: {
  value: CompanyChoices;
  onChange: (patch: Partial<CompanyChoices>) => void;
  cityPending: boolean;
  onCityPending: (pending: boolean) => void;
  disabled?: boolean;
  creating?: boolean;
}) {
  const { locale, t } = useLocale();
  const s = t.pages.newCompany;
  const text = copy[locale];
  const id = useId();
  const [cityLabel, setCityLabel] = useState(value.city);
  const [cityKey, setCityKey] = useState<string>();
  const [self, setSelf] = useState<Employee | null>(null);
  const [cityCountry, setCityCountry] = useState(value.countryCode);
  useEffect(() => {
    const controller = new AbortController();
    employees('', controller.signal)
      .then((result) => {
        if (!controller.signal.aborted && result.selfOnly) setSelf(result.items[0] ?? null);
      })
      .catch(() => {
        /* Opening the field retries the directory request. */
      });
    return () => controller.abort();
  }, []);
  const countries = useMemo(() => searchCompanyCountries('', locale), [locale]);
  const country = countries.find((option) => option.code === value.countryCode);
  useEffect(() => {
    if (!country || !value.city || cityCountry !== value.countryCode) return;
    const controller = new AbortController();
    searchCompanyCities(value.countryCode, value.city, locale, controller.signal)
      .then((rows) => {
        const matches = rows.filter((row) => row.value === value.city);
        if (!controller.signal.aborted && matches.length === 1) {
          setCityLabel(matches[0]!.label);
          setCityKey(matches[0]!.id);
        }
      })
      .catch(() => {
        /* Keep the saved text when the city directory is unavailable. */
      });
    return () => controller.abort();
  }, [country, value.city, value.countryCode, cityCountry, locale]);
  const countryOptions = useCallback(
    async (query: string) =>
      searchCompanyCountries(query, locale).map((row) => ({
        value: row.code,
        label: row.label,
        secondary: row.code,
      })),
    [locale],
  );
  const cityOptions = useCallback(
    async (query: string, signal: AbortSignal) =>
      (await searchCompanyCities(value.countryCode, query, locale, signal)).map((row) => ({
        key: row.id,
        value: row.value,
        label: row.label,
      })),
    [value.countryCode, locale],
  );
  const managerOptions = useCallback(async (query: string, signal: AbortSignal) => {
    const { items, selfOnly } = await employees(query, signal);
    if (!signal.aborted && selfOnly && !query) setSelf(items[0] ?? null);
    return items.map((employee) => {
      const namesake = items.some(
        (other) =>
          other.id !== employee.id &&
          other.displayName === employee.displayName &&
          other.position === employee.position,
      );
      const secondary = [employee.position, namesake && employee.id.slice(-8)].filter(Boolean).join(' · ');
      return { value: employee.id, label: employee.displayName, secondary: secondary || undefined };
    });
  }, []);
  const manager = self && creating && !value.managerUserId ? self.displayName : value.manager;
  const managerKey = value.managerUserId ?? (manager ? 'saved-name' : '');
  const common = {
    disabled,
    loadingLabel: text.loading,
    errorLabel: text.failed,
    noResultsLabel: text.empty,
    typeToSearchLabel: text.empty,
    moreResultsLabel: (n: number) => `+${n} ${text.more}`,
  };
  const field = 'grid content-start gap-1.5 text-sm text-text-2';
  function clearCity() {
    onChange({ city: '' });
    setCityLabel('');
    setCityKey(undefined);
    setCityCountry(value.countryCode);
    onCityPending(false);
  }
  return (
    <>
      <div className={field}>
        <label htmlFor={id + '-country'}>{s.fieldCountry}</label>
        <AutocompleteSelect
          {...common}
          inputId={id + '-country'}
          value={value.countryCode}
          placeholder={text.search}
          selectedOption={{ value: value.countryCode, label: country?.label ?? value.countryCode }}
          loadOptions={countryOptions}
          clearLabel={`${text.clear} · ${s.fieldCountry}`}
          onChange={(countryCode) => {
            onChange({ countryCode });
            onCityPending(Boolean(value.city && countryCode !== cityCountry));
          }}
        />
      </div>
      <div className={field}>
        <label htmlFor={id + '-city'}>{s.fieldCity}</label>
        <AutocompleteSelect
          key={value.countryCode}
          {...common}
          inputId={id + '-city'}
          value={value.city}
          disabled={disabled || !country}
          selectedOption={{ key: cityKey, value: value.city, label: cityLabel || value.city }}
          loadOptions={cityOptions}
          placeholder={text.city}
          typeToSearchLabel={text.city}
          clearLabel={`${text.clear} · ${s.fieldCity}`}
          ariaDescribedBy={cityPending || !country ? id + '-city-help' : undefined}
          onChange={(city, label, key) => {
            onChange({ city });
            setCityLabel(label);
            setCityKey(key);
            setCityCountry(value.countryCode);
            onCityPending(false);
          }}
        />
        {(cityPending || !country) && (
          <p id={id + '-city-help'} role="status" className="text-xs text-text-2">
            {cityPending ? text.confirmCity : text.countryFirst}
          </p>
        )}
        {!country && value.city && (
          <button
            type="button"
            disabled={disabled}
            className="w-fit text-accent underline"
            onClick={clearCity}
          >
            {text.clear} · {s.fieldCity}
          </button>
        )}
      </div>
      <div className={field}>
        <label htmlFor={id + '-manager'}>{s.fieldManager}</label>
        <AutocompleteSelect
          {...common}
          inputId={id + '-manager'}
          value={managerKey}
          loadOptions={managerOptions}
          placeholder={text.search}
          selectedOption={{ value: managerKey, label: manager }}
          hideClear={Boolean(self)}
          clearLabel={`${text.clear} · ${s.fieldManager}`}
          ariaDescribedBy={self ? id + '-manager-help' : undefined}
          onChange={(managerUserId, manager) => onChange({ managerUserId: managerUserId || null, manager })}
        />
        {self && (
          <p className="text-xs text-text-2" id={id + '-manager-help'}>
            {text.self}
          </p>
        )}
      </div>
    </>
  );
}
