/**
 * Minimal Router shape that the action registry relies on (FEAT-075).
 * Matches what `next/navigation`'s useRouter() returns — kept as a
 * separate file so command-palette-actions.ts has no React-runtime deps
 * and stays unit-testable.
 */
export interface Router {
  push: (href: string) => void;
}
