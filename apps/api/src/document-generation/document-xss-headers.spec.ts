/**
 * Generated-document XSS hardening (BUG-144) regression gate.
 *
 * The inline HTML download must carry a CSP `sandbox` (no allow-scripts /
 * allow-same-origin) so admin-customizable template HTML containing <script>
 * cannot execute in the authenticated origin.
 */

import 'reflect-metadata';
import { DocumentGenerationController } from './document-generation.controller';

// Nest stores @Header(...) entries under this metadata key on the handler.
const HEADERS_METADATA = '__headers__';

describe('Generated document download XSS headers (BUG-144)', () => {
  const headers: Array<{ name: string; value: string }> =
    Reflect.getMetadata(
      HEADERS_METADATA,
      DocumentGenerationController.prototype.downloadDocument,
    ) ?? [];

  const find = (name: string) =>
    headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value;

  it('sets a CSP sandbox with no script execution', () => {
    const csp = find('Content-Security-Policy');
    expect(csp).toBeDefined();
    expect(csp).toContain('sandbox');
    expect(csp).toContain("default-src 'none'");
    // sandbox without allow-scripts → scripts blocked; ensure we did not opt back in
    expect(csp).not.toContain('allow-scripts');
    expect(csp).not.toContain('allow-same-origin');
  });

  it('sets X-Content-Type-Options: nosniff', () => {
    expect(find('X-Content-Type-Options')).toBe('nosniff');
  });
});
