'use client';

// Company logo with image-slot + text fallback.
// Props logoUrl/name take priority over env vars NEXT_PUBLIC_COMPANY_LOGO_URL / NEXT_PUBLIC_COMPANY_NAME.

interface Props {
  /**
   * 'light' — renders on light backgrounds (dark text, amber dot)
   * 'dark'  — renders on dark backgrounds (white text, amber-300 dot)
   */
  variant?: 'light' | 'dark';
  /** Override logo height in px (default: 28) */
  height?: number;
  /** Runtime company name override (from DB settings) */
  name?: string;
  /** Runtime logo URL override (from DB settings) */
  logoUrl?: string | null;
}

export function CompanyLogo({ variant = 'light', height = 28, name, logoUrl: logoUrlProp }: Props) {
  const logoUrl = logoUrlProp ?? process.env.NEXT_PUBLIC_COMPANY_LOGO_URL ?? '';
  const companyName = name ?? process.env.NEXT_PUBLIC_COMPANY_NAME ?? 'Toplegen';

  // 1. Explicit tenant logo (DB/env override) wins. On dark surfaces we place
  //    the logo on a white plate rather than inverting it — `brightness-0 invert`
  //    only works for transparent single-colour art and turns an opaque-bg logo
  //    into a solid white box. A plate renders ANY uploaded logo correctly.
  if (logoUrl) {
    if (variant === 'dark') {
      return (
        <span className="inline-flex items-center rounded-md bg-white px-1.5 py-1">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={logoUrl}
            alt={companyName}
            style={{ height: Math.max(height - 8, 12), width: 'auto', objectFit: 'contain' }}
          />
        </span>
      );
    }
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={logoUrl}
        alt={companyName}
        style={{ height, width: 'auto', objectFit: 'contain' }}
      />
    );
  }

  // 2. Default Toplegen brand → official wordmark SVG (brand book 2026).
  if (companyName === 'Toplegen') {
    const src = variant === 'dark'
      ? '/brand/logo-horizontal-white.svg'
      : '/brand/logo-horizontal.svg';
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={src} alt="Toplegen" style={{ height, width: 'auto', objectFit: 'contain' }} />
    );
  }

  // 3. Custom company name without a logo — brand-blue dot + name.
  return (
    <span className="flex items-center gap-2 select-none">
      <span
        className="inline-block h-2 w-2 rounded-full flex-shrink-0"
        style={{ background: variant === 'dark' ? '#5c8aff' : '#2f6bff' }}
        aria-hidden
      />
      <span
        className={[
          'font-semibold tracking-tight leading-none',
          variant === 'dark' ? 'text-white' : 'text-slate-950',
        ].join(' ')}
        style={{ fontSize: Math.round(height * 0.57) }}
      >
        {companyName}
      </span>
    </span>
  );
}
