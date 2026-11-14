import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { OAuthTransition } from './oauth-transition';

describe('OAuth transition guidance', () => {
  it.each([undefined, null, '', 'future_policy'])('never presents unknown policy %s as updated', refreshPolicy => {
    const html = renderToStaticMarkup(<OAuthTransition locale="en" refreshPolicy={refreshPolicy} resourceUrl="https://owned.example/mcp" />);
    expect(html).toContain('Unknown mode');
    expect(html).not.toContain('Updated mode');
    expect(html).not.toContain('<details');
  });
  it('shows updated mode without implying a replaced or disconnected connection', () => {
    const html = renderToStaticMarkup(<OAuthTransition locale="en" refreshPolicy="rotating_v2" resourceUrl="https://owned.example/mcp" />);
    expect(html).toContain('Updated mode');
    expect(html).not.toContain('<details');
  });
  it.each(['ru', 'en', 'he'] as const)('renders read-only native guidance and current resource in %s', locale => {
    const fetchBefore = global.fetch;
    const fetchMock = jest.fn(); global.fetch = fetchMock;
    try {
      const html = renderToStaticMarkup(<OAuthTransition locale={locale} refreshPolicy="legacy_stable_v1" resourceUrl="https://owned.example/mcp" />);
      expect(html).toContain('<details');
      expect(html).toContain('<summary');
      expect(html.match(/<li>/g)).toHaveLength(4);
      expect(html).toContain('https://owned.example/mcp');
      expect(html).toContain(`dir="${locale === 'he' ? 'rtl' : 'ltr'}"`);
      expect(html).not.toContain('<button');
      expect(fetchMock).not.toHaveBeenCalled();
    } finally { global.fetch = fetchBefore; }
  });
  it('requires new registration, consent, actual read proof and separate exact-ID disconnect', () => {
    const html = renderToStaticMarkup(<OAuthTransition locale="en" refreshPolicy="legacy_stable_v1" resourceUrl="https://owned.example/mcp" />);
    expect(html).toContain('new client registration');
    expect(html).toContain('approve access');
    expect(html).toContain('safe read-only request');
    expect(html).toContain('Last used time alone does not prove');
    expect(html).toContain('disconnect the old connection separately by its ID');
    expect(html).toContain('Matching names do not mean');
    expect(html).toContain('Reconnect alone is not enough');
  });
});
