/**
 * WCAG 2.1 contrast ratio calculator.
 *
 * Per W3C: contrast ratio = (L1 + 0.05) / (L2 + 0.05), where L1/L2 are the
 * relative luminances of the two colors. Pass/fail thresholds:
 *   - 4.5:1  AA  text   (the bar for body text)
 *   - 3.0:1  AA  large text or UI components / borders / icons
 *   - 7.0:1  AAA text   (stricter)
 */

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Parse `#rgb`, `#rrggbb`, or `rgb(r,g,b)` into [r,g,b] in 0..255. Returns null on parse failure. */
export function parseColor(input: string): [number, number, number] | null {
  const s = input.trim();

  // #rgb or #rrggbb
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3) {
      const r = parseInt(hex[0]! + hex[0]!, 16);
      const g = parseInt(hex[1]! + hex[1]!, 16);
      const b = parseInt(hex[2]! + hex[2]!, 16);
      if ([r, g, b].some((v) => Number.isNaN(v))) return null;
      return [r, g, b];
    }
    if (hex.length === 6) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      if ([r, g, b].some((v) => Number.isNaN(v))) return null;
      return [r, g, b];
    }
    return null;
  }

  // rgb(r, g, b) / rgba(r, g, b, a)
  const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(s);
  if (m) {
    return [
      clamp(parseInt(m[1]!, 10), 0, 255),
      clamp(parseInt(m[2]!, 10), 0, 255),
      clamp(parseInt(m[3]!, 10), 0, 255),
    ];
  }

  return null;
}

/** Per WCAG 2.1: convert sRGB channel (0..1) into linearized luminance component. */
function linearize(channel: number): number {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** Relative luminance per WCAG 2.1. */
export function relativeLuminance(rgb: [number, number, number]): number {
  const [r, g, b] = rgb;
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

/** Contrast ratio between two colors. Returns null if either color fails to parse. */
export function contrastRatio(a: string, b: string): number | null {
  const colA = parseColor(a);
  const colB = parseColor(b);
  if (!colA || !colB) return null;
  const lA = relativeLuminance(colA);
  const lB = relativeLuminance(colB);
  const lighter = Math.max(lA, lB);
  const darker = Math.min(lA, lB);
  return (lighter + 0.05) / (darker + 0.05);
}

export interface WcagCheck {
  /** Contrast ratio, e.g. 4.7. `null` when either color failed to parse. */
  ratio: number | null;
  /** Pass/fail vs the 4.5:1 (AA text) bar. */
  passesText: boolean;
  /** Pass/fail vs the 3.0:1 (AA UI components / large text) bar. */
  passesUi: boolean;
}

/**
 * Evaluate accent color against light + dark surfaces.
 * `surfaceLight` defaults to white (#ffffff), `surfaceDark` to slate-950 (#020617).
 */
export function evaluateAccent(
  accent: string,
  surfaceLight = '#ffffff',
  surfaceDark = '#020617',
): { onLight: WcagCheck; onDark: WcagCheck } {
  const onLight = check(accent, surfaceLight);
  const onDark = check(accent, surfaceDark);
  return { onLight, onDark };
}

function check(a: string, b: string): WcagCheck {
  const ratio = contrastRatio(a, b);
  if (ratio === null) {
    return { ratio: null, passesText: false, passesUi: false };
  }
  return { ratio, passesText: ratio >= 4.5, passesUi: ratio >= 3 };
}
