import { appendRefMarker, parseRefMarker } from './inbox-ref-parser';

describe('supplier inquiry reference markers', () => {
  it('parses a stable INQ reference', () => {
    expect(parseRefMarker('Quote [ref:INQ-2026-ABC123]')).toEqual({
      raw: '[ref:INQ-2026-ABC123]',
      entityType: 'supplier_inquiry',
      entityRef: 'INQ-2026-ABC123',
    });
  });

  it('keeps the last marker authoritative', () => {
    expect(
      parseRefMarker('[ref:RFQ-2026-1] reply [ref:INQ-2026-2]')?.entityType,
    ).toBe('supplier_inquiry');
  });

  it('does not duplicate an existing inquiry marker', () => {
    expect(appendRefMarker('Request [REF:inq-2026-1]', 'INQ-2026-1')).toBe('Request [REF:inq-2026-1]');
    expect(appendRefMarker('Request [ref:INQ-2026-1]', 'INQ-2026-1')).toBe(
      'Request [ref:INQ-2026-1]',
    );
  });
});
