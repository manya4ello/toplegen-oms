import { HelpService } from './help.service';

describe('HelpService product documentation search', () => {
  it('finds the external-AI connection guide for ordinary Russian wording', () => {
    const service = new HelpService(null, null, null);
    service.onModuleInit();

    const results = service.searchProductDocs('Как подключить агента?', 'ru', 3);

    expect(results.length).toBeGreaterThan(0);
    expect(results[0]?.chunk.sourceFile).toBe('docs/API_EXTERNAL_AI.ru.md');
    expect(results[0]?.chunk.content).toContain('## Подключение Внешнего AI');
    // The address sits in whichever chunk of the guide the index cut it into.
    expect(results.some((result) => result.chunk.content.includes('https://api.toplegen.com/mcp'))).toBe(true);
  });
});
