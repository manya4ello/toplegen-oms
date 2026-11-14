/**
 * Button primitive — design handoff (`primitives.jsx`).
 *
 * Four variants × destructive flag:
 *   primary    — accent bg, white text (CTA)
 *   primary-contrast — theme-aware accent-hover bg, inverse text (AA contrast CTA)
 *   secondary  — surface bg + border (default)
 *   ghost      — transparent, text-2 color
 *
 * Sizes (height / padding / font-size):
 *   sm — 26 / 10 / 12
 *   md — 30 / 12 / 12.5  (default)
 *   lg — 34 / 14 / 13
 *
 * Radius: 6px (rounded-input). Use `rounded-full` only on dedicated pill buttons.
 */

import type { ButtonHTMLAttributes, CSSProperties, ReactNode } from 'react';

export type ButtonVariant = 'primary' | 'primary-contrast' | 'secondary' | 'ghost';
export type ButtonSize = 'sm' | 'md' | 'lg';

interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  destructive?: boolean;
  leftIcon?: ReactNode;
  rightIcon?: ReactNode;
  children: ReactNode;
}

const SIZE: Record<ButtonSize, { h: number; px: number; f: number }> = {
  sm: { h: 26, px: 10, f: 12 },
  md: { h: 30, px: 12, f: 12.5 },
  lg: { h: 34, px: 14, f: 13 },
};

export function Button({
  variant = 'secondary',
  size = 'md',
  destructive = false,
  leftIcon,
  rightIcon,
  children,
  style,
  disabled,
  ...rest
}: ButtonProps) {
  const sz = SIZE[size];
  const base: CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    height: sz.h,
    padding: `0 ${sz.px}px`,
    borderRadius: 6,
    fontSize: sz.f,
    fontWeight: 500,
    lineHeight: 1,
    border: '1px solid transparent',
    whiteSpace: 'nowrap',
    transition: 'background 0.12s ease, border-color 0.12s ease, color 0.12s ease, opacity 0.12s ease',
    opacity: disabled ? 0.55 : 1,
    cursor: disabled ? 'not-allowed' : 'pointer',
  };

  let skin: CSSProperties;
  if (destructive) {
    skin = variant === 'primary' || variant === 'primary-contrast'
      ? {
          background: 'var(--tone-critical-fg)',
          color: '#fff',
          borderColor: 'var(--tone-critical-fg)',
        }
      : {
          background: 'var(--bg-surface)',
          color: 'var(--tone-critical-fg)',
          borderColor: 'var(--tone-critical-bd)',
        };
  } else if (variant === 'primary-contrast') {
    skin = {
      background: 'var(--accent-hover)',
      color: 'var(--text-inverse)',
      borderColor: 'var(--accent-hover)',
    };
  } else if (variant === 'primary') {
    skin = {
      background: 'var(--accent)',
      color: '#fff',
      borderColor: 'var(--accent)',
    };
  } else if (variant === 'ghost') {
    skin = {
      background: 'transparent',
      color: 'var(--text-2)',
      borderColor: 'transparent',
    };
  } else {
    skin = {
      background: 'var(--bg-surface)',
      color: 'var(--text-1)',
      borderColor: 'var(--border-2)',
    };
  }

  return (
    <button
      type={rest.type ?? 'button'}
      disabled={disabled}
      {...rest}
      style={{ ...base, ...skin, ...style }}
    >
      {leftIcon}
      {children}
      {rightIcon}
    </button>
  );
}
