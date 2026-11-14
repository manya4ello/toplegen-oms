/**
 * Helpers for web specs that run under jsdom (`@jest-environment jsdom`), not a
 * spec itself (Jest only collects `*.spec.ts(x)`). jsdom ships no fetch API, no
 * `TextEncoder`, no `AbortSignal.timeout` and no `crypto.randomUUID`, which the product code
 * calls directly, so a spec installs these outer-boundary stand-ins once.
 */
import { randomUUID } from 'node:crypto';
import { TextEncoder } from 'node:util';

/** A `Response` stand-in that is enough for `ok`, `status`, `headers`, `json()`, `text()` and `clone()`. */
export function jsonResponse(body: unknown, status = 200): Response {
  const text = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'Content-Type': 'application/json' }),
    json: async () => JSON.parse(text),
    text: async () => text,
    clone: () => jsonResponse(body, status),
  } as unknown as Response;
}

/** What a dropped connection looks like to `fetch`. */
export const lostReply = (): never => { throw new TypeError('network lost'); };

export function installBrowserShims(): void {
  const signal = AbortSignal as unknown as { timeout?: (ms: number) => AbortSignal };
  globalThis.TextEncoder ??= TextEncoder;
  signal.timeout ??= () => new AbortController().signal;
  if (typeof globalThis.crypto?.randomUUID !== 'function') {
    Object.defineProperty(globalThis, 'crypto', { value: { ...globalThis.crypto, randomUUID }, configurable: true });
  }
}

/**
 * Some client code keeps module-level state (a cached runtime-config request),
 * so a spec needs a fresh copy of the product modules per test. React itself is
 * handed through untouched, because two copies of it would break hooks.
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const sharedReact = require('react');
export function freshModules(): void {
  jest.resetModules();
  jest.doMock('react', () => sharedReact);
}
