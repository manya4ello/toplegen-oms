import type { CSSProperties } from 'react';

// ── Deterministic colour palette from name hash ────────────────────────────

const PALETTE = [
  { bg: '#1e3a5f', text: '#ffffff' }, // navy
  { bg: '#5b21b6', text: '#ffffff' }, // violet
  { bg: '#065f46', text: '#ffffff' }, // emerald
  { bg: '#92400e', text: '#ffffff' }, // amber-dark
  { bg: '#9f1239', text: '#ffffff' }, // rose
  { bg: '#164e63', text: '#ffffff' }, // cyan-dark
  { bg: '#1e1b4b', text: '#ffffff' }, // indigo-deep
  { bg: '#374151', text: '#ffffff' }, // slate
] as const;

function hashName(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) {
    h = (h * 31 + name.charCodeAt(i)) % PALETTE.length;
  }
  return Math.abs(h);
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) {
    return ((parts[0]?.[0] ?? '') + (parts[parts.length - 1]?.[0] ?? '')).toUpperCase();
  }
  return name.slice(0, 2).toUpperCase();
}

// ── Sizes ──────────────────────────────────────────────────────────────────

const SIZE: Record<AvatarSize, { px: number; font: string }> = {
  xs: { px: 24, font: '9px' },
  sm: { px: 32, font: '11px' },
  md: { px: 40, font: '13px' },
  lg: { px: 52, font: '17px' },
  xl: { px: 72, font: '22px' },
};

export type AvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

// ── Component ──────────────────────────────────────────────────────────────

interface AvatarProps {
  name: string;
  src?: string | null;
  size?: AvatarSize;
  className?: string;
}

export function Avatar({ name, src, size = 'md', className = '' }: AvatarProps) {
  const { px, font } = SIZE[size];
  const color = PALETTE[hashName(name)]!;
  const initials = getInitials(name);

  const shared: CSSProperties = {
    width: px,
    height: px,
    minWidth: px,
    borderRadius: '50%',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    flexShrink: 0,
  };

  if (src) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={src}
        alt={name}
        style={{ ...shared, objectFit: 'cover' }}
        className={className}
      />
    );
  }

  return (
    <span
      aria-label={name}
      style={{
        ...shared,
        background: color.bg,
        color: color.text,
        fontSize: font,
        fontWeight: 600,
        letterSpacing: '0.04em',
        userSelect: 'none',
      }}
      className={className}
    >
      {initials}
    </span>
  );
}
