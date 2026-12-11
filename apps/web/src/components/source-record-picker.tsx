'use client';

import type { ComponentProps } from 'react';
import { AutocompleteSelect, type AutocompleteOption } from './autocomplete-select';
import type { Locale } from '@/lib/i18n';

const copy = {
  en: ['Search by name or number', 'No matches', 'Source unavailable', 'Loading…', 'Clear selection'],
  ru: ['Поиск по названию или номеру', 'Ничего не найдено', 'Источник недоступен', 'Загрузка…', 'Очистить выбор'],
  he: ['חיפוש לפי שם או מספר', 'לא נמצאו התאמות', 'המקור אינו זמין', 'בטעינה…', 'ניקוי הבחירה'],
} as const;

export function mapSourceOptions(data: unknown): AutocompleteOption[] {
  return (data as { items: AutocompleteOption[] }).items;
}

export function SourceRecordPicker({ locale, label, ...props }: ComponentProps<typeof AutocompleteSelect> & { locale: Locale; label: string }) {
  const [search, empty, error, loading, clear] = copy[locale];
  return <div className="grid gap-1 text-sm font-medium">
    <label htmlFor={props.inputId}>{label}</label>
    <AutocompleteSelect clearSelectionOnSearch ariaLabel={label} placeholder={search} typeToSearchLabel={search} noResultsLabel={empty}
      errorLabel={error} clearLabel={clear} loadingLabel={loading} mapResponse={mapSourceOptions} {...props} />
  </div>;
}
