"use client";

import { useState, useRef, useEffect, useCallback, useId } from "react";
import type { KeyboardEvent } from "react";

import { decideComboboxKeyAction } from "./autocomplete-keyboard";

export interface AutocompleteOption {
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
  /** Static options (used instead of endpoint if provided) */
  options?: AutocompleteOption[];
  /** Hydrated label for a selected value that may not be in the current search page. */
  selectedOption?: AutocompleteOption | null;
  /** Transform API response to options array */
  mapResponse?: (data: unknown) => AutocompleteOption[];
  /** Currently selected value */
  value: string;
  /** Called when selection changes */
  onChange: (value: string, label: string) => void;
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
  required?: boolean;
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
  options: staticOptions,
  selectedOption,
  mapResponse,
  value,
  onChange,
  textValue,
  onTextChange,
  placeholder = "Search…",
  name,
  className = "",
  disabled = false,
  inputId,
  required = false,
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
  const [selectedLabel, setSelectedLabel] = useState("");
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
      setSelectedLabel("");
      return;
    }
    const found =
      (selectedOption?.value === value ? selectedOption : null) ??
      (staticOptions ?? options).find((o) => o.value === value);
    if (found) setSelectedLabel(found.label);
  }, [value, selectedOption, staticOptions, options]);

  useEffect(() => () => requestRef.current?.controller.abort(), []);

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
    async (q: string) => {
      if (!endpoint) return;
      requestRef.current?.controller.abort();
      const run = (requestRef.current?.run ?? 0) + 1;
      const controller = new AbortController();
      requestRef.current = { run, controller };
      setLoading(true);
      try {
        const res = await fetch(
          buildAutocompleteRequestUrl(endpoint, q),
          {
            credentials: "include",
            signal: controller.signal,
          },
        );
        if (res.ok) {
          const data = await res.json();
          const mapped = mapResponse ? mapResponse(data) : [];
          if (isLatestAutocompleteRun(requestRef.current?.run, run)) setOptions(mapped);
        }
      } catch {
        /* ignore */
      }
      if (isLatestAutocompleteRun(requestRef.current?.run, run)) setLoading(false);
    },
    [endpoint, mapResponse],
  );

  function handleInputChange(q: string) {
    setQuery(q);
    setOpen(true);
    setActiveIndex(-1);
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

    if (endpoint) {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(() => void fetchOptions(q), 250);
    }
  }

  function handleSelect(opt: AutocompleteOption) {
    onChange(opt.value, opt.label);
    setSelectedLabel(opt.label);
    setQuery("");
    setOpen(false);
    setActiveIndex(-1);
    inputRef.current?.focus();
  }

  function handleClear() {
    onChange("", "");
    setSelectedLabel("");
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
    } else if (endpoint && options.length === 0) {
      void fetchOptions(initialQuery);
    }
  }

  const displayOptions = options.slice(0, 30);
  const remaining = options.length - 30;
  const selectedIndex = displayOptions.findIndex((opt) => opt.value === value);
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
    <div ref={wrapperRef} className={`relative ${className}`}>
      {name && <input type="hidden" name={name} value={value} />}
      <div className="relative">
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          value={open ? query : selectedLabel || textValue || ''}
          onChange={(e) => handleInputChange(e.target.value)}
          onFocus={handleFocus}
          onKeyDown={handleKeyDown}
          placeholder={selectedLabel || placeholder}
          disabled={disabled}
          required={required}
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
        {value && !disabled && (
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
              {query ? noResultsLabel : typeToSearchLabel}
            </p>
          )}
          {displayOptions.map((opt, index) => {
            const active = index === activeIndex;
            const selected = opt.value === value;
            return (
              <button
                key={opt.value}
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
          {remaining > 0 && (
            <p className="border-t border-border-1 px-3 py-2 text-xs text-text-3">
              {moreResultsLabel(remaining)}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
