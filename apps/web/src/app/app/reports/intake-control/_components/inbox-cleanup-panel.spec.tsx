import { renderToStaticMarkup } from 'react-dom/server';
import { InboxCleanupPanel } from './inbox-cleanup-panel';

jest.mock('@/components/providers', () => ({
  useLocale: () => ({ locale: 'ru' }),
}));

describe('InboxCleanupPanel', () => {
  it('explains preview-first cleanup and the source-mailbox boundary', () => {
    const html = renderToStaticMarkup(<InboxCleanupPanel />);

    expect(html).toContain('Очистка исторического шума');
    expect(html).toContain('Сначала получите отчёт');
    expect(html).toContain('письма в исходном ящике останутся без изменений');
    expect(html).toContain('Показать кандидатов');
    expect(html).not.toContain('Убрать из работы ·');
  });
});
