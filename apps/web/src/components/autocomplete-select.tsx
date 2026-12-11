"use client";

import { useState, useRef, useEffect, useCallback, useId } from "react";
import type { KeyboardEvent } from "react";

import { decideComboboxKeyAction } from "./autocomplete-keyboard";

export interface AutocompleteOption {
  key?: string;
  value: string;
  label: string;
  secondary?: string;
}

export function isLatestAutocompleteRun(activeRun: number | undefined, completedRun: number) {
  return activeRun === completedRun;
}

export function buildAutocompleteRequestUrl(endpoint: string, query: string) {
  return `${endpoint}${endpoint.includes("?") ? "&" : "?"}q=${encodeURIComponent(query)}`;
}

interface AutocompleteSelectProps {
  /** API endpoint to fetch options from (appended with ?q=...) */
  endpoint?: string;
  /** Opt-in continuation for endpoints returning { items, nextCursor }. */
  nextPageLabel?: string;
  /** Static options (used instead of endpoint if provided) */
  options?: AutocompleteOption[];
  /** Hydrated label for a selected value that may not be in the current search page. */
  selectedOption?: AutocompleteOption | null;
  /** Transform API response to options array */
  mapResponse?: (data: unknown) => AutocompleteOption[];
  loadOptions?: (query: string, signal: AbortSignal) => Promise<AutocompleteOption[]>;
  errorLabel?: string;
  hideClear?: boolean;
  /** Currently selected value */
  value: string;
  /** Called when selection changes */
  onChange: (value: string, label: string, optionKey?: string) => void;
  /** Optional controlled free text for search-and-select fields. */
  textValue?: string;
  /** Called on every typed query; selecting still uses onChange. */
  onTextChange?: (value: string) => void;
  /** Placeholder text */
  placeholder?: string;
  /** Input name for forms */
  name?: string;
  /** CSS class for the wrapper */
  className?: string;
  /** Disabled state */
  disabled?: boolean;
  /** Id and validation attributes for the visible combobox input */
  inputId?: string;
  ariaLabel?: string;
  clearSelectionOnSearch?: boolean;
  autoFocus?: boolean;
  testId?: string;
  required?: boolean;
  selectionRequiredLabel?: string;
  ariaInvalid?: boolean;
  ariaDescribedBy?: string;
  /** Localized accessible and status copy */
  clearLabel?: string;
  loadingLabel?: string;
  noResultsLabel?: string;
  typeToSearchLabel?: string;
  moreResultsLabel?: (count: number) => string;
}

export function AutocompleteSelect({
  endpoint,
  nextPageLabel,
  options: staticOptions,
  selectedOption,
  mapResponse,
  loadOptions,
  errorLabel,
  hideClear = false,
  value,
  onChange,
  textValue,
  onTextChange,
  placeholder = "Search…",
  name,
  className = "",
  disabled = false,
  inputId,
  ariaLabel,
  clearSelectionOnSearch = false,
  autoFocus,
  testId,
  required = false,
  selectionRequiredLabel,
  ariaInvalid = false,
  ariaDescribedBy,
  clearLabel = "Clear selection",
  loadingLabel = "Loading…",
  noResultsLabel = "No results",
  typeToSearchLabel = "Type to search",
  moreResultsLabel = (count) => `+${count} more…`,
}: AutocompleteSelectProps) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<AutocompleteOption[]>(
    staticOptions ?? [],
  );
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [selection, setSelection] = useState<AutocompleteOption | null>(null);
  const selectedLabel = selection?.value === value ? selection.label : "";
  const [nextPage, setNextPage] = useState<{ query: string; cursor: string } | null>(null);
  const [visibleCount, setVisibleCount] = useState(30);
  const [activeIndex, setActiveIndex] = useState(-1);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const requestRef = useRef<{ run: number; controller: AbortController } | null>(null);
  const idBase = useId().replace(/:/g, "");
  const listboxId = `${idBase}-autocomplete-listbox`;

  // Resolve selected label on mount / value change
  useEffect(() => {
    if (!value) {
      setSelection(null);
      return;
    }
    const found =
      (selectedOption?.value === value ? selectedOption : null) ??
      (staticOptions ?? options).find((o) => o.value === value);
    if (found) setSelection(previous => previous?.value === found.value && previous.label === found.label ? previous : found);
  }, [value, selectedOption, staticOptions, options]);

  useEffect(() => () => {
    clearTimeout(debounceRef.current);
    requestRef.current?.controller.abort();
  }, []);

  useEffect(() => {
    inputRef.current?.setCustomValidity(required && !value && selectionRequiredLabel ? selectionRequiredLabel : "");
  }, [value, required, selectionRequiredLabel]);

  // Close on outside click
  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (
        wrapperRef.current &&
        !wrapperRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
        setQuery("");
        setActiveIndex(-1);
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, []);

  const fetchOptions = useCallback(
    async (q: string, cursor?: string) => {
      if (!endpoint && !loadOptions) return;
      requestRef.current?.controller.abort();
      const run = (requestRef.current?.run ?? 0) + 1;
      const controller = new AbortController();
      requestRef.current = { run, controller };
      setLoading(true);
      setFailed(false);
      if (!cursor) setNextPage(null);
      try {
        let continuation: string | null = null;
        let mapped: AutocompleteOption[];
        if (loadOptions) {
          mapped = await loadOptions(q, controller.signal);
        } else {
          const url = buildAutocompleteRequestUrl(endpoint!, q);
          const res = await fetch(cursor ? `${url}&cursor=${encodeURIComponent(cursor)}` : url, {
            credentials: "include",
            signal: controller.signal,
          });
          if (!res.ok) throw new Error('Options unavailable');
          const data = await res.json();
          mapped = mapResponse ? mapResponse(data) : [];
          if (nextPageLabel && typeof data?.nextCursor === 'string' && data.nextCursor !== cursor) continuation = data.nextCursor;
        }
        if (!controller.signal.aborted && isLatestAutocompleteRun(requestRef.current?.run, run)) {
          setOptions(previous => cursor ? [...previous, ...mapped] : mapped);
          setNextPage(continuation ? { query: q, cursor: continuation } : null);
          if (cursor) setVisibleCount(count => count + 30);
        }
      } catch {
        if (!controller.signal.aborted && isLatestAutocompleteRun(requestRef.current?.run, run)) {
          setOptions([]);
          setNextPage(null);
          setFailed(true);
        }
      }
      if (!controller.signal.aborted && isLatestAutocompleteRun(requestRef.current?.run, run)) setLoading(false);
    },
    [endpoint, mapResponse, loadOptions, nextPageLabel],
  );

  function handleInputChange(q: string) {
    setVisibleCount(30);
    setQuery(q);
    setNextPage(null);
    setOpen(true);
    setActiveIndex(-1);
    if (clearSelectionOnSearch && value) onChange("", "");
    onTextChange?.(q);

    if (staticOptions) {
      const lower = q.toLowerCase();
      setOptions(
        staticOptions.filter(
          (o) =>
            o.label.toLowerCase().includes(lower) ||
            (o.secondary?.toLowerCase().includes(lower) ?? false),
        ),
      );
      return;
    }

    if (endpoint || loadOptions) {
      requestRef.current?.controller.abort();
      setOptions([]);
      setFailed(false);
      setLoading(true);
      if (debounceRef.current) clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(() => void fetchOptions(q), 250);
    }
  }

  function handleSelect(opt: AutocompleteOption) {
    if (opt.key !== undefined) onChange(opt.value, opt.label, opt.key);
    else onChange(opt.value, opt.label);
    setSelection(opt);
    setQuery("");
    setOpen(false);
    setActiveIndex(-1);
    inputRef.current?.focus();
  }

  function handleClear() {
    onChange("", "");
    setSelection(null);
    setQuery("");
    setActiveIndex(-1);
    inputRef.current?.focus();
  }

  function handleFocus() {
    setOpen(true);
    const initialQuery = onTextChange ? textValue ?? selectedLabel : '';
    if (onTextChange) setQuery(initialQuery);
    if (staticOptions) {
      setOptions(staticOptions);
    } else if (loadOptions || (endpoint && options.length === 0)) {
      void fetchOptions(initialQuery);
    }
  }

  const displayOptions = options.slice(0, visibleCount);
  const remaining = options.length - visibleCount;
  const selectedIndex = displayOptions.findIndex((opt) => opt.value === value && (!selectedOption?.key || selectedOption.key === opt.key));
  const activeOptionId =
    open && activeIndex >= 0 && activeIndex < displayOptions.length
      ? `${listboxId}-option-${activeIndex}`
      : undefined;

  useEffect(() => {
    if (!open || displayOptions.length === 0) {
      if (activeIndex !== -1) setActiveIndex(-1);
      return;
    }
    if (activeIndex >= displayOptions.length) {
      setActiveIndex(displayOptions.length - 1);
    }
  }, [activeIndex, displayOptions.length, open]);

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (open && event.key === 'ArrowDown' && remaining > 0 && activeIndex === displayOptions.length - 1) {
      event.preventDefault();
      setVisibleCount(count => count + 30);
      setActiveIndex(displayOptions.length);
      return;
    }
    const action = decideComboboxKeyAction(event, {
      open,
      activeIndex,
      optionCount: displayOptions.length,
      selectedIndex,
    });
    if (!action) return;
    if (action.preventDefault) event.preventDefault();

    if (action.type === "select") {
      const option = displayOptions[action.activeIndex];
      if (option) handleSelect(option);
      return;
    }

    if (action.type === "close") {
      setOpen(false);
      setQuery("");
      setActiveIndex(-1);
      return;
    }

    setOpen(true);
    setActiveIndex(action.activeIndex);
  }

  return (
    <div ref={wrapperRef} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) { setOpen(false); setQuery(""); setActiveIndex(-1); }
    }} className={`relative ${className}`}>
      {name && <input type="hidden" name={name} value={value} />}
      <div className="relative">
        <input
          ref={inputRef}
          autoFocus={autoFocus}
          id={inputId}
          aria-label={ariaLabel}
          data-testid={testId}
          type="text"
          value={open ? query : selectedLabel || textValue || ''}
          onChange={(e) => handleInputChange(e.target.value)}
          onFocus={handleFocus}

          onKeyDown={handleKeyDown}
          placeholder={selectedLabel || placeholder}
          disabled={disabled}
          required={required && !value && !textValue}
          autoComplete="off"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open && !disabled}
          aria-controls={listboxId}
          aria-haspopup="listbox"
          aria-activedescendant={activeOptionId}
          aria-invalid={ariaInvalid || undefined}
          aria-describedby={ariaDescribedBy}
          aria-busy={loading || undefined}
          className="w-full rounded-input border border-border-1 bg-surface px-3 py-2 text-sm text-text-1 outline-none transition placeholder:text-text-3 focus-visible:ring-2 focus-visible:ring-accent-border disabled:opacity-50"
        />
        {value && !disabled && !hideClear && (
          <button
            type="button"
            onClick={handleClear}
            onMouseDown={(event) => event.preventDefault()}
            aria-label={clearLabel}
            className="absolute end-2 top-1/2 -translate-y-1/2 rounded-full p-1 text-text-3 hover:text-text-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
          >
            <svg
              className="h-3.5 w-3.5"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M6 18L18 6M6 6l12 12"
              />
            </svg>
          </button>
        )}
      </div>

      {open && (
        <div
          id={listboxId}
          role="listbox"
          className="absolute inset-x-0 top-full z-50 mt-1 max-h-60 overflow-y-auto rounded-card border border-border-1 bg-surface shadow-pop"
        >
          {loading && (
            <p className="px-3 py-2 text-xs text-text-3" aria-live="polite">
              {loadingLabel}
            </p>
          )}
          {!loading && displayOptions.length === 0 && (
            <p className="px-3 py-2 text-xs text-text-3" aria-live="polite">
              {failed && errorLabel ? errorLabel : query ? noResultsLabel : typeToSearchLabel}
            </p>
          )}
          {displayOptions.map((opt, index) => {
            const active = index === activeIndex;
            const selected = index === selectedIndex;
            return (
              <button
                key={opt.key ?? opt.value}
                id={`${listboxId}-option-${index}`}
                role="option"
                aria-selected={selected}
                type="button"
                tabIndex={-1}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => handleSelect(opt)}
                className={`flex w-full flex-col px-3 py-2 text-start text-sm text-text-1 transition hover:bg-hover ${
                  selected ? "bg-selected font-medium" : ""
                } ${
                  active
                    ? "bg-selected ring-1 ring-inset ring-accent-border"
                    : ""
                }`}
              >
                <span>{opt.label}</span>
                {opt.secondary && (
                  <span className="text-xs text-text-3">{opt.secondary}</span>
                )}
              </button>
            );
          })}
          {remaining <= 0 && nextPage && !loading && <button type="button" className="border-t border-border-1 px-3 py-2 text-xs text-text-2"
            onMouseDown={event => event.preventDefault()} onClick={() => { void fetchOptions(nextPage.query, nextPage.cursor); inputRef.current?.focus(); }}>
            {nextPageLabel}
          </button>}
          {remaining > 0 && (
            <button type="button" className="border-t border-border-1 px-3 py-2 text-xs text-text-2" onMouseDown={event => event.preventDefault()} onClick={() => { setVisibleCount(count => count + 30); inputRef.current?.focus(); }}>
              {moreResultsLabel(remaining)}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
