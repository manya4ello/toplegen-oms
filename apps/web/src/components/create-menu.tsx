'use client';

import Link from 'next/link';
import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useLocale } from '@/components/providers';
import {
  decideCreateMenuKeyAction,
  type CreateMenuKeyAction,
} from './create-menu-keyboard';

/**
 * Quick-create menu — design brief §2.3.
 * Renders a "+" button in the AppBar with a dropdown of entity-create shortcuts.
 *
 * For now each item navigates to the relevant index page where the existing
 * create-flow buttons live (CreateRfqButton, CreateQuotationButton…). When
 * direct create modals become available system-wide, swap each href for a
 * modal-trigger callback.
 */

interface CreateOption {
  href: string;
  label: string;
  hint?: string;
}

export function CreateMenu() {
  const { t } = useLocale();
  const labels = t.nav.items;

  const options: CreateOption[] = [
    { href: '/app/sales-orders', label: labels.salesOrders ?? 'Sales order' },
    { href: '/app/rfqs',         label: labels.rfqs        ?? 'RFQ' },
    { href: '/app/quotations',   label: labels.quotations  ?? 'Quotation' },
    { href: '/app/companies/new', label: labels.companies  ?? 'Company' },
    { href: '/app/products',     label: labels.products    ?? 'Product' },
    { href: '/app/my-tasks',     label: labels.myTasks     ?? 'Task' },
  ];

  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<Array<HTMLAnchorElement | null>>([]);
  const [activeIndex, setActiveIndex] = useState(-1);
  const idBase = useId();
  const triggerId = `${idBase}-create-trigger`;
  const menuId = `${idBase}-create-menu`;
  const optionCount = options.length;

  const closeMenu = ({ returnFocus = false }: { returnFocus?: boolean } = {}) => {
    setOpen(false);
    setActiveIndex(-1);
    if (returnFocus) triggerRef.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) closeMenu();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeMenu({ returnFocus: true });
    };
    document.addEventListener('mousedown', onClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  useEffect(() => {
    if (!open || activeIndex < 0) return;
    itemRefs.current[activeIndex]?.focus();
  }, [activeIndex, open]);

  const applyKeyAction = (
    action: CreateMenuKeyAction | null,
    event: ReactKeyboardEvent<HTMLElement>,
  ) => {
    if (!action) return false;
    if (action.preventDefault) event.preventDefault();
    event.stopPropagation();

    if (action.type === 'open') {
      setOpen(true);
      setActiveIndex(action.activeIndex);
      return true;
    }

    if (action.type === 'move') {
      setActiveIndex(action.activeIndex);
      return true;
    }

    if (action.type === 'close') {
      closeMenu({ returnFocus: action.focusTrigger });
      return true;
    }

    return false;
  };

  const onTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    applyKeyAction(
      decideCreateMenuKeyAction(event, {
        activeIndex,
        itemCount: optionCount,
        open,
        source: 'trigger',
      }),
      event,
    );
  };

  const onMenuItemKeyDown = (
    event: ReactKeyboardEvent<HTMLAnchorElement>,
    index: number,
  ) => {
    const action = decideCreateMenuKeyAction(event, {
      activeIndex: index,
      itemCount: optionCount,
      open,
      source: 'menu',
    });

    if (action?.type === 'activate') {
      event.preventDefault();
      event.stopPropagation();
      closeMenu();
      event.currentTarget.click();
      return;
    }

    applyKeyAction(action, event);
  };

  return (
    <div ref={ref} className="relative">
      <button
        id={triggerId}
        ref={triggerRef}
        type="button"
        onClick={() => {
          if (open) {
            closeMenu();
            return;
          }
          setOpen(true);
          setActiveIndex(-1);
        }}
        onKeyDown={onTriggerKeyDown}
        aria-haspopup="menu"
        aria-controls={menuId}
        aria-expanded={open}
        aria-label="Create new"
        title="Create new"
        className="inline-flex h-8 min-w-8 items-center justify-center gap-1 rounded-md bg-[var(--accent)] px-2.5 text-[12.5px] font-medium text-[var(--text-inverse)] transition-colors hover:bg-[var(--accent-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-border)] [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-w-11"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
          <path d="M12 5v14M5 12h14" />
        </svg>
        <span className="hidden md:inline">Create</span>
      </button>

      {open && (
        <div
          id={menuId}
          role="menu"
          aria-labelledby={triggerId}
          className="absolute end-0 top-9 z-50 w-56 overflow-hidden rounded-lg border border-border-1 bg-surface py-1 shadow-[var(--shadow-2)] [@media(pointer:coarse)]:top-12"
        >
          {options.map((opt, index) => (
            <Link
              key={opt.href}
              ref={(node) => {
                itemRefs.current[index] = node;
              }}
              href={opt.href}
              role="menuitem"
              tabIndex={activeIndex === index ? 0 : -1}
              data-active={activeIndex === index}
              onFocus={() => setActiveIndex(index)}
              onKeyDown={(event) => onMenuItemKeyDown(event, index)}
              onClick={() => closeMenu()}
              className="flex h-9 items-center px-3 text-[13px] text-text-2 outline-none transition-colors hover:bg-accent-tint hover:text-accent focus:bg-accent-tint focus:text-accent data-[active=true]:bg-accent-tint data-[active=true]:text-accent [@media(pointer:coarse)]:h-11"
            >
              <span className="flex-1 truncate">{opt.label}</span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
