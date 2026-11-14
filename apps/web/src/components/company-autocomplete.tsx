'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';

import { decideComboboxKeyAction } from './autocomplete-keyboard';

interface CompanyOption {
  id: string;
  displayName: string;
}

interface CompanyAutocompleteProps {
  ariaLabel?: string;
  labels?: { loading: string; clear: string; empty: string; refine: string };
  value: string;
  options: CompanyOption[];
  disabled?: boolean;
  placeholder?: string;
  allowCreate?: boolean;
  onChange: (id: string, displayName: string) => void;
  onCreateNew?: (name: string) => void;
}

export function CompanyAutocomplete({
  ariaLabel,
  labels,
  value,
  options,
  disabled,
  placeholder = 'Начните вводить название…',
  allowCreate,
  onChange,
  onCreateNew,
}: CompanyAutocompleteProps) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const ref = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const idBase = useId().replace(/:/g, '');
  const listboxId = `${idBase}-company-listbox`;

  const selectedLabel = options.find((o) => o.id === value)?.displayName ?? '';

  useEffect(() => {
    if (!open) setQuery('');
  }, [open]);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
        setActiveIndex(-1);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const normalizeSearch = (value: string) => value.trim().toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  const filtered = query.trim()
    ? options.filter((o) =>
        normalizeSearch(o.displayName).includes(normalizeSearch(query)),
      )
    : options;
  const visibleOptions = filtered.slice(0, 50);
  const canCreate = filtered.length === 0 && Boolean(allowCreate && query.trim() && onCreateNew);
  const optionCount = visibleOptions.length + (canCreate ? 1 : 0);
  const selectedIndex = visibleOptions.findIndex((opt) => opt.id === value);
  const activeOptionId = open && activeIndex >= 0 && activeIndex < optionCount
    ? `${listboxId}-option-${activeIndex}`
    : undefined;

  useEffect(() => {
    if (!open || optionCount === 0) {
      if (activeIndex !== -1) setActiveIndex(-1);
      return;
    }
    if (activeIndex >= optionCount) {
      setActiveIndex(optionCount - 1);
    }
  }, [activeIndex, open, optionCount]);

  const handleSelect = useCallback(
    (opt: CompanyOption) => {
      onChange(opt.id, opt.displayName);
      setOpen(false);
      setActiveIndex(-1);
      inputRef.current?.focus();
    },
    [onChange],
  );

  const handleCreate = useCallback(() => {
    const trimmed = query.trim();
    if (!trimmed || !onCreateNew) return;
    onCreateNew(trimmed);
    setOpen(false);
    setActiveIndex(-1);
    inputRef.current?.focus();
  }, [onCreateNew, query]);

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    const action = decideComboboxKeyAction(event, {
      open,
      activeIndex,
      optionCount,
      selectedIndex,
    });
    if (!action) return;
    if (action.preventDefault) event.preventDefault();

    if (action.type === 'select') {
      const option = visibleOptions[action.activeIndex];
      if (option) {
        handleSelect(option);
      } else if (canCreate && action.activeIndex === visibleOptions.length) {
        handleCreate();
      }
      return;
    }

    if (action.type === 'close') {
      setOpen(false);
      setActiveIndex(-1);
      return;
    }

    setOpen(true);
    setActiveIndex(action.activeIndex);
  }

  return (
    <div ref={ref} className="relative">
      <input
        aria-label={ariaLabel}
        ref={inputRef}
        type="text"
        value={open ? query : selectedLabel}
        onChange={(e) => {
          setQuery(e.target.value);
          setActiveIndex(-1);
          if (!open) setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={handleKeyDown}
        disabled={disabled}
        placeholder={disabled ? labels?.loading ?? 'Загрузка…' : placeholder}
        className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm"
        autoComplete="off"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open && !disabled}
        aria-controls={listboxId}
        aria-haspopup="listbox"
        aria-activedescendant={activeOptionId}
      />
      {value && !open && (
        <button
          type="button"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => { onChange('', ''); setOpen(true); setActiveIndex(-1); inputRef.current?.focus(); }}
          className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
          aria-label={labels?.clear ?? 'Очистить'}
        >
          ×
        </button>
      )}
      {open && !disabled && (
        <div
          id={listboxId}
          role="listbox"
          className="absolute z-50 mt-1 max-h-60 w-full overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-lg"
        >
          {filtered.length === 0 && !allowCreate && (
            <p className="px-3 py-2 text-xs text-slate-400">{labels?.empty ?? 'Ничего не найдено'}</p>
          )}
          {canCreate && (
            <button
              id={`${listboxId}-option-0`}
              role="option"
              aria-selected={false}
              type="button"
              tabIndex={-1}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setActiveIndex(0)}
              onClick={handleCreate}
              className={`w-full px-3 py-2 text-left text-sm font-medium text-indigo-600 transition hover:bg-indigo-50 ${
                activeIndex === 0 ? 'bg-indigo-50 ring-1 ring-inset ring-accent-border' : ''
              }`}
            >
              + Создать «{query.trim()}»
            </button>
          )}
          {filtered.length > 0 && (
            visibleOptions.map((opt, index) => {
              const active = index === activeIndex;
              const selected = opt.id === value;
              return (
                <button
                  key={opt.id}
                  id={`${listboxId}-option-${index}`}
                  role="option"
                  aria-selected={selected}
                  type="button"
                  tabIndex={-1}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => handleSelect(opt)}
                  className={`w-full px-3 py-2 text-left text-sm transition hover:bg-slate-50 ${
                    selected ? 'bg-slate-100 font-medium' : ''
                  } ${
                    active ? 'bg-selected ring-1 ring-inset ring-accent-border' : ''
                  }`}
                >
                  {opt.displayName}
                </button>
              );
            })
          )}
          {filtered.length > 50 && (
            <p className="px-3 py-1.5 text-xs text-slate-400">{labels?.refine ?? 'Уточните поиск…'}</p>
          )}
        </div>
      )}
    </div>
  );
}
