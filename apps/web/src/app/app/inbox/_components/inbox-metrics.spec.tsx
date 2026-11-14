import { renderToStaticMarkup } from 'react-dom/server';
import { dict } from '@/lib/i18n';
import { InboxMetrics } from './inbox-metrics';

describe('InboxMetrics', () => {
  it('renders three explicitly named sets in a compact mobile-safe grid', () => {
    const html = renderToStaticMarkup(
      <div dir="rtl">
        <InboxMetrics
          metrics={{ unread: 7, untriaged: 4, actionRequired: 2 }}
          copy={dict.he.pages.inbox.metrics}
        />
      </div>,
    );

    expect(html).toContain('dir="rtl"');
    expect(html).toContain(`aria-label="${dict.he.pages.inbox.metrics.heading}"`);
    expect(html).toContain('grid-cols-3');
    expect(html).toContain('min-w-0');
    expect(html).toContain('>7<');
    expect(html).toContain('>4<');
    expect(html).toContain('>2<');
    expect(html.indexOf('<dt')).toBeLessThan(html.indexOf('<dd'));
  });
});
