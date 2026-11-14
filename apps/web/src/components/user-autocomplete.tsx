"use client";

import { useEffect, useRef, useState } from "react";

interface UserOption {
  id: string;
  displayName: string;
  login: string;
  roles?: string[];
}

interface UserAutocompleteProps {
  value: string;
  options: UserOption[];
  disabled?: boolean;
  placeholder?: string;
  onChange: (displayName: string) => void;
  onSelect?: (user: UserOption | null) => void;
}

export function UserAutocomplete({
  value,
  options,
  disabled,
  placeholder = "Search user…",
  onChange,
  onSelect,
}: UserAutocompleteProps) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
        setQuery("");
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const lower = query.trim().toLowerCase();
  const filtered = lower
    ? options.filter(
        (u) =>
          u.displayName.toLowerCase().includes(lower) ||
          u.login.toLowerCase().includes(lower),
      )
    : options;

  return (
    <div ref={ref} className="relative">
      <input
        type="text"
        value={open ? query : value}
        onChange={(e) => {
          setQuery(e.target.value);
          if (!open) setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        disabled={disabled}
        placeholder={disabled ? "Loading…" : placeholder}
        autoComplete="off"
        className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none transition focus:border-slate-400 focus:bg-white disabled:opacity-50"
      />
      {value && !open && !disabled && (
        <button
          type="button"
          onClick={() => {
            onChange("");
            onSelect?.(null);
            setOpen(true);
          }}
          className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
          aria-label="Clear"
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
      {open && !disabled && (
        <div className="absolute z-50 mt-1 max-h-60 w-full overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-lg">
          {filtered.length === 0 && (
            <p className="px-3 py-2 text-xs text-slate-400">No results</p>
          )}
          {filtered.slice(0, 30).map((u) => (
            <button
              key={u.id}
              type="button"
              onClick={() => {
                onChange(u.displayName);
                onSelect?.(u);
                setOpen(false);
                setQuery("");
              }}
              className={`flex w-full flex-col px-3 py-2 text-left text-sm transition hover:bg-slate-50 ${
                u.displayName === value ? "bg-slate-100 font-medium" : ""
              }`}
            >
              <span className="text-slate-900">{u.displayName}</span>
              <span className="text-xs text-slate-400">{u.login}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
