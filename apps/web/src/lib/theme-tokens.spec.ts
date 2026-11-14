import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Every colour utility the app writes must resolve to a token the theme
 * actually defines.
 *
 * Tailwind silently emits nothing for a class it does not know, so a typo like
 * `bg-surface-1` (the theme defines `surface` and `surface-2`, never
 * `surface-1`) produces an element with no background at all — and on a white
 * page in a light theme nobody notices. It shipped: the quotation screen's
 * "Generate document" menu rendered transparent over the panel behind it, and
 * five other files carried the same class. Two more families had drifted the
 * same way, `tone-danger-fg` and `tone-positive-fg`, where the theme names them
 * `tone-critical-fg` and `tone-success-fg`.
 *
 * The build cannot catch this and neither can a type-checker, so it is checked
 * here. Only the project's own token families are inspected — Tailwind's
 * built-in palette (`bg-white`, `text-red-500`) is none of our business.
 */

const SRC = join(__dirname, '..');
const GLOBALS = join(SRC, 'app', 'globals.css');

/** Families defined by this project's theme, not by Tailwind. */
const FAMILIES = [
  'surface',
  'canvas',
  'accent',
  'tone',
  'text',
  'border',
  'hover',
  'active',
  'selected',
  'ai',
];

const UTILITY = new RegExp(
  String.raw`(?<![\w-])(?:bg|text|border|ring|fill|stroke|divide|from|to|via)-((?:${FAMILIES.join('|')})[a-z0-9-]*)`,
  'g',
);

function definedTokens(): Set<string> {
  const css = readFileSync(GLOBALS, 'utf8');
  return new Set(
    [...css.matchAll(/--color-([a-z0-9-]+)\s*:/g)].map((match) => match[1]!),
  );
}

function sourceFiles(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      if (entry !== 'node_modules') sourceFiles(path, found);
    } else if (/\.tsx?$/.test(entry) && !/\.spec\.tsx?$/.test(entry)) {
      found.push(path);
    }
  }
  return found;
}

describe('theme colour utilities', () => {
  it('defines every project colour token the source refers to', () => {
    const defined = definedTokens();
    // Sanity: if the token scrape breaks, the whole test would pass vacuously.
    expect(defined.has('surface')).toBe(true);
    expect(defined.has('text-1')).toBe(true);
    expect(defined.size).toBeGreaterThan(20);

    const unknown: string[] = [];
    for (const file of sourceFiles(SRC)) {
      const contents = readFileSync(file, 'utf8');
      for (const match of contents.matchAll(UTILITY)) {
        const token = match[1]!;
        if (!defined.has(token)) {
          unknown.push(`${file.slice(SRC.length + 1)}: ${match[0]}`);
        }
      }
    }

    expect([...new Set(unknown)]).toEqual([]);
  });
});
